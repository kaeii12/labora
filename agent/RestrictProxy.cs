// Labora v0.6.1 adayı — Yerel filtre proxy'si (öğrenci Agent'ı, yönetici hakkı GEREKTİRMEZ).
// 127.0.0.1'de dinler; CONNECT (https) ve düz http isteklerinde HEDEF ALAN ADINA bakar, kara listedekini keser.
// TLS içeriğine BAKMAZ/çözmez; sertifika kurmaz. Yalnızca "hangi siteye bağlanıyor" bilgisini kullanır.
// Not: öğrenci proxy ayarını elle kapatabilir/VPN kullanabilir — bu bir CAYDIRICIDIR, yönetici düzeyi engel değildir.
#nullable disable
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

static class RestrictMatch
{
    /// <summary>host, kural alan adının kendisi veya alt alanıysa eşleşen kuralı döndürür; yoksa null.</summary>
    public static string Match(string host, IEnumerable<string> rules)
    {
        if (string.IsNullOrEmpty(host)) return null;
        host = host.Trim().TrimEnd('.').ToLowerInvariant();
        foreach (var r in rules)
            if (host == r || (host.Length > r.Length && host.EndsWith("." + r, StringComparison.Ordinal))) return r;
        return null;
    }

    /// <summary>"host:port", "[::1]:443" veya "host" -> (host, port).</summary>
    public static bool SplitHostPort(string s, int defPort, out string host, out int port)
    {
        host = null; port = defPort;
        if (string.IsNullOrWhiteSpace(s)) return false;
        s = s.Trim();
        if (s.StartsWith("["))
        {
            int e = s.IndexOf(']'); if (e < 0) return false;
            host = s.Substring(1, e - 1);
            if (e + 1 < s.Length) { if (s[e + 1] != ':' || !int.TryParse(s.Substring(e + 2), out port)) return false; }
        }
        else
        {
            int c = s.LastIndexOf(':');
            if (c >= 0) { host = s.Substring(0, c); if (!int.TryParse(s.Substring(c + 1), out port)) return false; }
            else host = s;
        }
        return host.Length > 0 && port > 0 && port < 65536;
    }
}

sealed class RestrictProxy : IDisposable
{
    readonly TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
    readonly CancellationTokenSource cts = new CancellationTokenSource();
    readonly HashSet<string> alwaysAllow;
    readonly ConcurrentDictionary<string, int> blocked = new ConcurrentDictionary<string, int>();
    volatile string[] rules = new string[0];
    int active;
    public int Port { get; private set; }

    public RestrictProxy(IEnumerable<string> alwaysAllowHosts)
    {
        alwaysAllow = new HashSet<string>(alwaysAllowHosts.Where(h => !string.IsNullOrEmpty(h)).Select(h => h.ToLowerInvariant()));
        alwaysAllow.Add("localhost"); alwaysAllow.Add("127.0.0.1"); alwaysAllow.Add("::1");
    }

    public void SetRules(IEnumerable<string> domains) { rules = domains.Select(d => d.Trim().ToLowerInvariant()).Where(d => d.Length > 0).Distinct().ToArray(); }

    public void Start()
    {
        listener.Start(64);
        Port = ((IPEndPoint)listener.LocalEndpoint).Port;
        Task.Run(AcceptLoop);
    }

    /// <summary>Son çağrıdan beri engellenen (alan adı → sayı).</summary>
    public Dictionary<string, int> DrainBlocked()
    {
        var o = new Dictionary<string, int>();
        foreach (var k in blocked.Keys.ToArray()) { int v; if (blocked.TryRemove(k, out v) && v > 0) o[k] = v; }
        return o;
    }

    public string Decide(string host)
    {
        if (alwaysAllow.Contains((host ?? "").ToLowerInvariant())) return null;
        return RestrictMatch.Match(host, rules);
    }

    async Task AcceptLoop()
    {
        while (!cts.IsCancellationRequested)
        {
            TcpClient c;
            try { c = await listener.AcceptTcpClientAsync(); }
            catch { if (cts.IsCancellationRequested) return; await Task.Delay(50); continue; }
            if (Interlocked.Increment(ref active) > 400) { Interlocked.Decrement(ref active); try { c.Close(); } catch { } continue; }
            _ = Task.Run(async () => { try { await Handle(c); } catch { } finally { Interlocked.Decrement(ref active); try { c.Close(); } catch { } } });
        }
    }

    static int HeadEnd(byte[] b, int len)
    {
        for (int i = 3; i < len; i++) if (b[i] == '\n' && b[i - 1] == '\r' && b[i - 2] == '\n' && b[i - 3] == '\r') return i + 1;
        return -1;
    }

    static async Task Reply(NetworkStream ns, string status, string html)
    {
        var body = Encoding.UTF8.GetBytes(html ?? "");
        var head = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n");
        await ns.WriteAsync(head, 0, head.Length); if (body.Length > 0) await ns.WriteAsync(body, 0, body.Length);
    }

    const string BlockPage = "<!doctype html><html lang=tr><meta charset=utf-8><title>Erişim kısıtlı</title><body style=\"font-family:Segoe UI,Arial;text-align:center;margin-top:15vh\"><h1>Bu siteye şu an erişilemiyor</h1><p>Öğretmeniniz bu ders için bu siteyi kısıtladı.</p></body></html>";

    async Task Handle(TcpClient c)
    {
        c.NoDelay = true;
        var ns = c.GetStream();
        var buf = new byte[16384]; int len = 0, end = -1;
        using (var hc = new CancellationTokenSource(10000))
        {
            while (end < 0 && len < buf.Length)
            {
                int n = await ns.ReadAsync(buf, len, buf.Length - len, hc.Token);
                if (n <= 0) return; len += n; end = HeadEnd(buf, len);
            }
        }
        if (end < 0) { await Reply(ns, "431 Request Header Fields Too Large", ""); return; }
        var lines = Encoding.ASCII.GetString(buf, 0, end).Split(new[] { "\r\n" }, StringSplitOptions.None);
        var first = lines[0].Split(' ');
        if (first.Length < 3) { await Reply(ns, "400 Bad Request", ""); return; }
        string method = first[0].ToUpperInvariant(), target = first[1], host; int port;
        bool connect = method == "CONNECT";
        if (connect) { if (!RestrictMatch.SplitHostPort(target, 443, out host, out port)) { await Reply(ns, "400 Bad Request", ""); return; } }
        else if (target.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
        {
            Uri u; if (!Uri.TryCreate(target, UriKind.Absolute, out u)) { await Reply(ns, "400 Bad Request", ""); return; }
            host = u.Host; port = u.Port;
        }
        else
        {
            var hl = lines.FirstOrDefault(l => l.StartsWith("Host:", StringComparison.OrdinalIgnoreCase));
            if (hl == null || !RestrictMatch.SplitHostPort(hl.Substring(5), 80, out host, out port)) { await Reply(ns, "400 Bad Request", ""); return; }
        }
        host = host.ToLowerInvariant().TrimEnd('.');
        var rule = Decide(host);
        if (rule != null)
        {
            blocked.AddOrUpdate(rule, 1, (k, v) => v + 1);
            if (connect) await Reply(ns, "403 Forbidden", ""); else await Reply(ns, "403 Forbidden", BlockPage);
            return;
        }
        using (var up = new TcpClient())
        {
            up.NoDelay = true;
            using (var cc = new CancellationTokenSource(10000))
            {
                var t = up.ConnectAsync(host, port);
                if (await Task.WhenAny(t, Task.Delay(10000, cc.Token)) != t) { await Reply(ns, "504 Gateway Timeout", ""); return; }
                try { await t; } catch { await Reply(ns, "502 Bad Gateway", ""); return; }
            }
            var us = up.GetStream();
            if (connect)
            {
                var ok = Encoding.ASCII.GetBytes("HTTP/1.1 200 Connection established\r\n\r\n");
                await ns.WriteAsync(ok, 0, ok.Length);
                if (len > end) await us.WriteAsync(buf, end, len - end);
            }
            else
            {
                var sb = new StringBuilder(lines[0]).Append("\r\n");
                for (int i = 1; i < lines.Length; i++)
                {
                    var l = lines[i]; if (l.Length == 0) continue;
                    if (l.StartsWith("Proxy-", StringComparison.OrdinalIgnoreCase) || l.StartsWith("Connection:", StringComparison.OrdinalIgnoreCase) || l.StartsWith("Keep-Alive:", StringComparison.OrdinalIgnoreCase)) continue;
                    sb.Append(l).Append("\r\n");
                }
                sb.Append("Connection: close\r\n\r\n");
                var h = Encoding.ASCII.GetBytes(sb.ToString());
                await us.WriteAsync(h, 0, h.Length);
                if (len > end) await us.WriteAsync(buf, end, len - end);
            }
            var a = Pipe(ns, us, up, c); var b = Pipe(us, ns, c, up);
            await Task.WhenAny(Task.WhenAll(a, b), Task.Delay(TimeSpan.FromMinutes(30)));
        }
    }

    static async Task Pipe(NetworkStream from, NetworkStream to, TcpClient src, TcpClient dst)
    {
        var b = new byte[16384];
        try
        {
            int n;
            while ((n = await from.ReadAsync(b, 0, b.Length)) > 0) await to.WriteAsync(b, 0, n);
        }
        catch { }
        try { dst.Client.Shutdown(SocketShutdown.Send); } catch { }
        // diğer yön de 30 sn içinde bitmezse bağlantı kapanır (Handle'daki using/Close)
        await Task.Delay(30000).ContinueWith(_ => { try { src.Close(); dst.Close(); } catch { } });
    }

    public void Dispose() { cts.Cancel(); try { listener.Stop(); } catch { } }
}
