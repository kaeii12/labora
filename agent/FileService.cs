// Labora v0.6.0 — Agent dosya aktarım mantığı (arayüzden bağımsız; Windows'a özel hiçbir şey kullanmaz).
// Güvenlik ilkeleri: alınan dosya ASLA çalıştırılmaz/açılmaz; ad ve uzantı Agent'ta yeniden denetlenir;
// indirme önce geçici dosyaya yapılır, SHA-256 doğrulanınca gerçek adına taşınır; mevcut dosya asla ezilmez.
using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

public sealed record TransferInfo(string TransferId, string FileName, long Size, string Sha256);
public sealed record CollectionInfo(string SessionId, string Title, string? Note, long MaxBytes, DateTime ExpiresAtUtc, string[] AllowedExtensions);
public sealed record SubmitResult(bool Ok, string Message, string? SavedAs);

public interface IFileHost
{
    void Log(string text);
    void Notice(string title, string text);
    void CollectionsChanged(IReadOnlyList<CollectionInfo> open);
}

public static class FileSafety
{
    static readonly HashSet<string> Blocked = new(StringComparer.OrdinalIgnoreCase)
    {
        "exe","msi","msp","bat","cmd","com","scr","pif","lnk","url","ps1","psm1","psd1","vbs","vbe","js","jse","wsf","wsh","hta",
        "jar","dll","sys","drv","ocx","reg","cpl","msc","gadget","inf","application","appref-ms","chm","iso","img","vhd","vhdx",
        "docm","xlsm","pptm","dotm","xltm","potm","ppam","xlam","sh","bash","apk","dmg","pkg","scf","sct","lib"
    };
    static readonly Regex Reserved = new(@"^(con|prn|aux|nul|com[1-9]|lpt[1-9])$", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public static string ExtOf(string name)
    {
        var i = name.LastIndexOf('.');
        return i > 0 && i < name.Length - 1 ? name[(i + 1)..].ToLowerInvariant() : "";
    }

    /// <summary>Yol parçalarını, geçersiz karakterleri, ayrılmış Windows adlarını ve yön değiştirme hilelerini temizler. Asla boş dönmez.</summary>
    public static string SanitizeFileName(string? input)
    {
        var s = (input ?? "").Normalize(NormalizationForm.FormC);
        var cut = s.LastIndexOfAny(new[] { '/', '\\' });
        if (cut >= 0) s = s[(cut + 1)..];
        var sb = new StringBuilder();
        foreach (var ch in s)
        {
            if (ch < 0x20 || ch == 0x7f || "<>:\"|?*".IndexOf(ch) >= 0) sb.Append('_');
            else if ((ch >= '‪' && ch <= '‮') || (ch >= '⁦' && ch <= '⁩') || ch == '‎' || ch == '‏') continue;
            else sb.Append(ch);
        }
        s = sb.ToString().Trim().Trim('.').Trim();
        if (s.Length == 0) s = "dosya";
        var ext = ExtOf(s);
        var baseName = ext.Length > 0 ? s[..(s.Length - ext.Length - 1)] : s;
        if (Reserved.IsMatch(baseName)) baseName = "_" + baseName;
        var max = 120 - (ext.Length > 0 ? ext.Length + 1 : 0);
        if (baseName.Length > max) baseName = baseName[..max];
        return ext.Length > 0 ? baseName + "." + ext : baseName;
    }

    /// <summary>null = sorun yok; aksi halde kullanıcıya gösterilecek neden.</summary>
    public static string? CheckName(string name, IEnumerable<string>? allowed = null)
    {
        var ext = ExtOf(name);
        if (ext.Length == 0) return "Dosya uzantısı yok";
        if (Blocked.Contains(ext)) return $".{ext} uzantılı dosyalar güvenlik nedeniyle kabul edilmez";
        var parts = name.ToLowerInvariant().Split('.');
        if (parts.Skip(1).SkipLast(1).Any(p => Blocked.Contains(p))) return "Dosya adında çalıştırılabilir uzantı var";
        if (allowed != null && !allowed.Contains(ext, StringComparer.OrdinalIgnoreCase)) return $".{ext} uzantısına izin verilmiyor";
        return null;
    }

    /// <summary>Hedef klasöre, mevcut dosyayı ezmeden taşır: ad.ext, ad (2).ext, ad (3).ext ...</summary>
    public static string MoveUnique(string source, string dir, string name)
    {
        var ext = Path.GetExtension(name);
        var stem = Path.GetFileNameWithoutExtension(name);
        for (var i = 1; i < 10000; i++)
        {
            var candidate = Path.Combine(dir, i == 1 ? name : $"{stem} ({i}){ext}");
            try
            {
                File.Move(source, candidate, overwrite: false);
                return Path.GetFileName(candidate);
            }
            catch (IOException) when (File.Exists(candidate)) { /* sonraki ad */ }
        }
        throw new IOException("Benzersiz dosya adı üretilemedi");
    }

    public static bool InsideDir(string dir, string path)
    {
        var d = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        return Path.GetFullPath(path).StartsWith(d, StringComparison.OrdinalIgnoreCase);
    }
}

public sealed class FileService : IDisposable
{
    static readonly Regex Id48 = new("^[0-9a-f]{48}$", RegexOptions.Compiled);
    static readonly Regex Hex64 = new("^[0-9a-f]{64}$", RegexOptions.Compiled);
    const long MinFreeAfter = 100L * 1024 * 1024;       // indirmeden sonra en az 100 MB boş alan
    const long AgentMaxFileBytes = 2L * 1024 * 1024 * 1024;

    readonly HttpClient http;
    readonly Uri baseUri;
    readonly string deviceId;
    readonly Func<string> key;
    readonly Func<string> incomingDir;
    readonly IFileHost host;
    readonly SemaphoreSlim wake = new(0, 1);
    readonly ConcurrentDictionary<string, CancellationTokenSource> active = new();
    readonly ConcurrentDictionary<string, DateTime> cancelledLocally = new(); // iptal bayrağı yalnızca kısa süre geçerli (sonradan yapılan 'yeniden dene' yutulmasın)
    readonly object ledgerLock = new();
    volatile IReadOnlyList<CollectionInfo> collections = Array.Empty<CollectionInfo>();
    bool moduleOffNoted;

    public IReadOnlyList<CollectionInfo> Collections => collections;
    public TimeSpan PollInterval { get; set; } = TimeSpan.FromSeconds(20);
    public TimeSpan ProgressInterval { get; set; } = TimeSpan.FromSeconds(1);
    public TimeSpan IdleTimeout { get; set; } = TimeSpan.FromSeconds(60);
    // Yalnızca testler için (üretimde kullanılmaz): parça başına yapay gecikme ve boş alan taklidi.
    public int TestChunkDelayMs { get; set; }
    public Func<string, long>? FreeSpaceOverride { get; set; }

    public static HttpClient CreateHttp() => new(new SocketsHttpHandler { AutomaticDecompression = DecompressionMethods.None, ConnectTimeout = TimeSpan.FromSeconds(15) })
    { Timeout = Timeout.InfiniteTimeSpan }; // akış: zaman aşımı istek bazında yönetilir

    public FileService(IFileHost host, HttpClient http, Uri baseUri, string deviceId, Func<string> key, Func<string> incomingDir)
    {
        this.host = host; this.http = http; this.baseUri = baseUri; this.deviceId = deviceId; this.key = key; this.incomingDir = incomingDir;
    }

    public void Wake() { try { if (wake.CurrentCount == 0) wake.Release(); } catch (SemaphoreFullException) { } }

    public void Cancel(string transferId)
    {
        if (!Id48.IsMatch(transferId)) return;
        cancelledLocally[transferId] = DateTime.UtcNow;
        if (active.TryGetValue(transferId, out var c)) { try { c.Cancel(); } catch (ObjectDisposedException) { } }
    }

    public void Dispose() { wake.Dispose(); }

    // ---------------- Ana döngü ----------------
    public async Task RunAsync(CancellationToken ct)
    {
        var backoff = 5;
        while (!ct.IsCancellationRequested)
        {
            var next = PollInterval;
            try
            {
                await PollOnceAsync(ct);
                backoff = 5;
                if (moduleOffNoted) next = TimeSpan.FromMinutes(5);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                host.Log("Dosya modülü: " + Clean(ex.Message) + $" ({backoff} sn sonra tekrar denenecek)");
                next = TimeSpan.FromSeconds(backoff);
                backoff = Math.Min(60, backoff * 2);
            }
            try { await wake.WaitAsync(next, ct); }
            catch (OperationCanceledException) { break; }
        }
    }

    public async Task PollOnceAsync(CancellationToken ct)
    {
        using var resp = await SendAsync(HttpMethod.Get, "api/agent/files/pending", null, ct, TimeSpan.FromSeconds(30));
        if (resp.StatusCode == HttpStatusCode.NotFound)
        {
            if (!moduleOffNoted) host.Log("Dosya modülü sunucuda kapalı (FILES_ENABLED). Dosya aktarımı yapılmayacak.");
            moduleOffNoted = true;
            return;
        }
        moduleOffNoted = false;
        if (resp.StatusCode == HttpStatusCode.Unauthorized) throw new InvalidOperationException("Sunucu kimliği kabul etmedi (cihaz onaylı mı?)");
        resp.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await ReadLimitedAsync(resp, 1024 * 1024, ct));
        var root = doc.RootElement;

        var cols = new List<CollectionInfo>();
        if (root.TryGetProperty("collections", out var ca) && ca.ValueKind == JsonValueKind.Array)
            foreach (var c in ca.EnumerateArray())
            {
                var sid = Str(c, "sessionId");
                if (!Id48.IsMatch(sid)) continue;
                var allowed = c.TryGetProperty("allowedExtensions", out var ae) && ae.ValueKind == JsonValueKind.Array
                    ? ae.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToArray() : Array.Empty<string>();
                DateTime.TryParse(Str(c, "expiresAt"), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var exp);
                cols.Add(new CollectionInfo(sid, Trunc(Str(c, "title"), 100), c.TryGetProperty("note", out var n) && n.ValueKind == JsonValueKind.String ? Trunc(n.GetString()!, 300) : null,
                    c.TryGetProperty("maxBytes", out var mb) && mb.TryGetInt64(out var m) ? m : 0, exp, allowed));
            }
        if (!cols.Select(x => x.SessionId).SequenceEqual(collections.Select(x => x.SessionId)))
        {
            collections = cols;
            host.CollectionsChanged(cols);
        }
        else collections = cols;

        if (root.TryGetProperty("transfers", out var ta) && ta.ValueKind == JsonValueKind.Array)
        {
            var list = new List<TransferInfo>();
            foreach (var t in ta.EnumerateArray())
            {
                var id = Str(t, "transferId");
                if (!Id48.IsMatch(id)) continue;
                list.Add(new TransferInfo(id, Str(t, "fileName"), t.TryGetProperty("size", out var s) && s.TryGetInt64(out var sz) ? sz : -1, Str(t, "sha256").ToLowerInvariant()));
            }
            foreach (var t in list)
            {
                ct.ThrowIfCancellationRequested();
                if (active.ContainsKey(t.TransferId)) continue;
                try { await ProcessTransferAsync(t, ct); }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { /* yerel iptal */ }
            }
        }
    }

    // ---------------- İndirme ----------------
    async Task ProcessTransferAsync(TransferInfo t, CancellationToken appCt)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(appCt);
        if (!active.TryAdd(t.TransferId, cts)) return;
        var dir = incomingDir();
        var part = Path.Combine(dir, $".labora-{t.TransferId}.part");
        try
        {
            if (cancelledLocally.TryRemove(t.TransferId, out var cancelAt) && DateTime.UtcNow - cancelAt < TimeSpan.FromSeconds(10)) { TryDelete(part); return; }

            // Daha önce kaydedilip sonucu bildirilememiş mi? Yeniden indirme, yalnızca sonucu yeniden bildir.
            var done = LedgerGet(dir, t.TransferId);
            if (done != null) { await ReportAsync(t.TransferId, true, done.Value.sha, done.Value.saved, null, appCt); return; }

            var safe = FileSafety.SanitizeFileName(t.FileName);
            var bad = FileSafety.CheckName(safe);
            if (bad != null) { await ReportAsync(t.TransferId, false, null, null, "Agent dosyayı reddetti: " + bad, appCt); return; }
            if (t.Size <= 0 || t.Size > AgentMaxFileBytes || !Hex64.IsMatch(t.Sha256)) { await ReportAsync(t.TransferId, false, null, null, "Geçersiz aktarım bilgisi", appCt); return; }

            Directory.CreateDirectory(dir);
            long have = File.Exists(part) ? new FileInfo(part).Length : 0;
            if (have > t.Size) { TryDelete(part); have = 0; }
            if (!HasSpace(dir, t.Size - have))
            {
                host.Notice("Disk alanı yetersiz", $"{safe} alınamadı. Lütfen yer açın.");
                await ReportAsync(t.TransferId, false, null, null, "Disk alanı yetersiz", appCt);
                return;
            }

            for (var attempt = 0; attempt < 2; attempt++)
            {
                if (attempt > 0) { TryDelete(part); have = 0; host.Log($"{safe}: doğrulama uyuşmadı, dosya baştan indiriliyor."); }
                var r = await DownloadPartAsync(t, part, have, cts.Token, appCt);
                if (r == DownloadOutcome.Retry || r == DownloadOutcome.Abandoned) return;
                if (r == DownloadOutcome.CancelledByTeacher)
                {
                    TryDelete(part);
                    host.Log($"{safe}: aktarım öğretmen tarafından iptal edildi.");
                    return;
                }
                var actual = await Sha256FileAsync(part, cts.Token);
                if (new FileInfo(part).Length == t.Size && actual == t.Sha256)
                {
                    var saved = FileSafety.MoveUnique(part, dir, safe);
                    LedgerPut(dir, t.TransferId, actual, saved);
                    await ReportAsync(t.TransferId, true, actual, saved, null, appCt);
                    host.Log($"Dosya alındı ve doğrulandı: {saved}");
                    host.Notice("Öğretmenden dosya geldi", saved);
                    return;
                }
                have = 0;
            }
            TryDelete(part);
            host.Notice("Dosya bozuk geldi", safe + " doğrulanamadı.");
            await ReportAsync(t.TransferId, false, null, null, "Doğrulama başarısız (SHA-256)", appCt);
        }
        finally { active.TryRemove(t.TransferId, out _); cancelledLocally.TryRemove(t.TransferId, out _); }
    }

    enum DownloadOutcome { Complete, Retry, Abandoned, CancelledByTeacher }

    async Task<DownloadOutcome> DownloadPartAsync(TransferInfo t, string part, long have, CancellationToken ct, CancellationToken appCt)
    {
        using var req = NewRequest(HttpMethod.Get, $"api/agent/files/{t.TransferId}/content");
        if (have > 0) req.Headers.Range = new RangeHeaderValue(have, null);
        using var headerCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        headerCts.CancelAfter(TimeSpan.FromSeconds(30));
        HttpResponseMessage resp;
        try { resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, headerCts.Token); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new TimeoutException("Sunucudan yanıt alınamadı"); }
        using (resp)
        {
            switch (resp.StatusCode)
            {
                case HttpStatusCode.OK or HttpStatusCode.PartialContent: break;
                case HttpStatusCode.ServiceUnavailable or HttpStatusCode.TooManyRequests:
                    var wait = (int)Math.Clamp(resp.Headers.RetryAfter?.Delta?.TotalSeconds ?? 5, 2, 120);
                    host.Log($"Sunucu meşgul; {wait} sn sonra tekrar denenecek.");
                    await Task.Delay(TimeSpan.FromSeconds(wait), appCt);
                    return DownloadOutcome.Retry;
                case HttpStatusCode.NotFound or HttpStatusCode.Gone or HttpStatusCode.Conflict:
                    host.Log("Aktarım artık geçerli değil (iptal edilmiş, süresi dolmuş veya tamamlanmış); yerel geçici dosya siliniyor.");
                    TryDelete(part);
                    return DownloadOutcome.Abandoned;
                case HttpStatusCode.Unauthorized: throw new InvalidOperationException("Sunucu kimliği kabul etmedi");
                default: throw new HttpRequestException($"İndirme başarısız: HTTP {(int)resp.StatusCode}");
            }
            if (resp.StatusCode == HttpStatusCode.OK && have > 0) { have = 0; TryDelete(part); } // sunucu aralığı yok saydı: baştan
            if (resp.StatusCode == HttpStatusCode.PartialContent && resp.Content.Headers.ContentRange?.From != have) throw new HttpRequestException("Sunucu beklenmeyen aralık döndürdü");

            await using var net = await resp.Content.ReadAsStreamAsync(ct);
            await using var fs = new FileStream(part, have > 0 ? FileMode.Append : FileMode.Create, FileAccess.Write, FileShare.Read, 81920, FileOptions.Asynchronous);
            var buf = new byte[81920];
            long got = have;
            var last = DateTime.UtcNow;
            long lastReported = -1;
            while (true)
            {
                using var idle = CancellationTokenSource.CreateLinkedTokenSource(ct);
                idle.CancelAfter(IdleTimeout);
                int n;
                try { n = await net.ReadAsync(buf, idle.Token); }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new TimeoutException("Aktarım durdu (zaman aşımı)"); }
                if (n == 0) break;
                await fs.WriteAsync(buf.AsMemory(0, n), ct);
                if (TestChunkDelayMs > 0) await Task.Delay(TestChunkDelayMs, ct);
                got += n;
                if (got > t.Size) throw new IOException("Sunucu beklenenden fazla veri gönderdi");
                if (DateTime.UtcNow - last >= ProgressInterval)
                {
                    last = DateTime.UtcNow;
                    if (await ReportProgressAsync(t.TransferId, got, ct)) return DownloadOutcome.CancelledByTeacher;
                    lastReported = got;
                }
            }
            await fs.FlushAsync(ct);
            if (got != t.Size) throw new IOException($"Dosya eksik geldi ({got}/{t.Size}); kaldığı yerden sürdürülecek");
            if (lastReported != got) await ReportProgressAsync(t.TransferId, got, ct);
            return DownloadOutcome.Complete;
        }
    }

    async Task<bool> ReportProgressAsync(string id, long received, CancellationToken ct)
    {
        try
        {
            using var content = new StringContent(JsonSerializer.Serialize(new { received }), Encoding.UTF8, "application/json");
            using var r = await SendAsync(HttpMethod.Post, $"api/agent/files/{id}/progress", content, ct, TimeSpan.FromSeconds(10));
            if (!r.IsSuccessStatusCode) return false;
            using var doc = JsonDocument.Parse(await ReadLimitedAsync(r, 4096, ct));
            return doc.RootElement.TryGetProperty("cancel", out var c) && c.ValueKind == JsonValueKind.True;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch { return false; } // ilerleme bildirimi başarısızsa indirme sürer
    }

    async Task ReportAsync(string id, bool ok, string? sha, string? savedAs, string? error, CancellationToken ct)
    {
        Exception? last = null;
        for (var i = 0; i < 3; i++)
        {
            try
            {
                using var content = new StringContent(JsonSerializer.Serialize(new { ok, sha256 = sha, savedAs, error }), Encoding.UTF8, "application/json");
                using var r = await SendAsync(HttpMethod.Post, $"api/agent/files/{id}/result", content, ct, TimeSpan.FromSeconds(15));
                if (r.IsSuccessStatusCode || r.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.UnprocessableEntity) return;
                last = new HttpRequestException($"Sonuç bildirilemedi: HTTP {(int)r.StatusCode}");
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested) { last = ex; }
            await Task.Delay(TimeSpan.FromSeconds(2), ct);
        }
        throw last ?? new HttpRequestException("Sonuç bildirilemedi");
    }

    // ---------------- Öğrenci teslimi (öğrenci dosyayı kendisi seçer) ----------------
    public async Task<SubmitResult> SubmitAsync(CollectionInfo c, string path, Action<long, long>? progress, CancellationToken ct)
    {
        try
        {
            if (!File.Exists(path)) return new(false, "Dosya bulunamadı", null);
            var name = FileSafety.SanitizeFileName(Path.GetFileName(path));
            var bad = FileSafety.CheckName(name, c.AllowedExtensions.Length > 0 ? c.AllowedExtensions : null);
            if (bad != null) return new(false, bad, null);
            var len = new FileInfo(path).Length;
            if (len <= 0) return new(false, "Dosya boş", null);
            if (c.MaxBytes > 0 && len > c.MaxBytes) return new(false, $"Dosya çok büyük (en fazla {c.MaxBytes / 1048576} MB)", null);
            if (DateTime.UtcNow > c.ExpiresAtUtc && c.ExpiresAtUtc != default) return new(false, "Toplama süresi dolmuş", null);

            string sha;
            await using (var h = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 81920, true)) sha = await Sha256StreamAsync(h, ct);

            await using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 81920, true);
            if (fs.Length != len) return new(false, "Dosya işlem sırasında değişti, tekrar deneyin", null);
            using var content = new StreamContent(new ProgressStream(fs, len, progress), 81920);
            content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            content.Headers.ContentLength = len;
            using var req = NewRequest(HttpMethod.Put, $"api/agent/collections/{c.SessionId}/submit");
            req.Content = content;
            req.Headers.TryAddWithoutValidation("x-file-name", Uri.EscapeDataString(name));
            req.Headers.TryAddWithoutValidation("x-file-sha256", sha);
            using var resp = await http.SendAsync(req, HttpCompletionOption.ResponseContentRead, ct);
            var body = await ReadLimitedAsync(resp, 64 * 1024, ct);
            string? err = null, saved = null;
            try
            {
                using var doc = JsonDocument.Parse(body);
                err = doc.RootElement.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() : null;
                saved = doc.RootElement.TryGetProperty("savedAs", out var s) && s.ValueKind == JsonValueKind.String ? s.GetString() : null;
            }
            catch (JsonException) { }
            if (resp.StatusCode == HttpStatusCode.Created) return new(true, "Dosya öğretmene teslim edildi", saved);
            return new(false, Clean(err ?? $"Sunucu hatası (HTTP {(int)resp.StatusCode})"), null);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { return new(false, "Gönderim iptal edildi", null); }
        catch (Exception ex) { return new(false, "Gönderilemedi: " + Clean(ex.Message), null); }
    }

    sealed class ProgressStream : Stream
    {
        readonly Stream inner; readonly long total; readonly Action<long, long>? cb; long sent; long lastTick;
        public ProgressStream(Stream inner, long total, Action<long, long>? cb) { this.inner = inner; this.total = total; this.cb = cb; }
        public override bool CanRead => true; public override bool CanSeek => inner.CanSeek; public override bool CanWrite => false;
        public override long Length => inner.Length; public override long Position { get => inner.Position; set => inner.Position = value; }
        public override void Flush() { }
        public override int Read(byte[] b, int o, int c) => Note(inner.Read(b, o, c));
        public override async ValueTask<int> ReadAsync(Memory<byte> m, CancellationToken ct = default) => Note(await inner.ReadAsync(m, ct));
        public override Task<int> ReadAsync(byte[] b, int o, int c, CancellationToken ct) => inner.ReadAsync(b, o, c, ct).ContinueWith(t => Note(t.Result), ct);
        int Note(int n) { sent += n; var now = Environment.TickCount64; if (cb != null && (now - lastTick > 200 || sent == total)) { lastTick = now; cb(sent, total); } return n; }
        public override long Seek(long o, SeekOrigin so) => inner.Seek(o, so);
        public override void SetLength(long v) => throw new NotSupportedException();
        public override void Write(byte[] b, int o, int c) => throw new NotSupportedException();
    }

    // ---------------- Yardımcılar ----------------
    HttpRequestMessage NewRequest(HttpMethod m, string path)
    {
        var req = new HttpRequestMessage(m, new Uri(baseUri, path));
        req.Headers.TryAddWithoutValidation("x-device-id", deviceId);
        req.Headers.TryAddWithoutValidation("x-agent-key", key()); // yalnızca başlıkta; günlüğe/arayüze yazılmaz
        return req;
    }

    async Task<HttpResponseMessage> SendAsync(HttpMethod m, string path, HttpContent? content, CancellationToken ct, TimeSpan timeout)
    {
        using var req = NewRequest(m, path);
        req.Content = content;
        using var c = CancellationTokenSource.CreateLinkedTokenSource(ct);
        c.CancelAfter(timeout);
        try { return await http.SendAsync(req, HttpCompletionOption.ResponseContentRead, c.Token); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new TimeoutException("Sunucudan yanıt alınamadı"); }
    }

    static async Task<string> ReadLimitedAsync(HttpResponseMessage r, int max, CancellationToken ct)
    {
        await using var s = await r.Content.ReadAsStreamAsync(ct);
        using var ms = new MemoryStream();
        var buf = new byte[8192];
        int n;
        while ((n = await s.ReadAsync(buf, ct)) > 0) { ms.Write(buf, 0, n); if (ms.Length > max) throw new InvalidDataException("Yanıt çok büyük"); }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    static async Task<string> Sha256FileAsync(string path, CancellationToken ct)
    {
        await using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
        return await Sha256StreamAsync(fs, ct);
    }
    static async Task<string> Sha256StreamAsync(Stream s, CancellationToken ct)
    {
        using var h = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buf = new byte[81920]; int n;
        while ((n = await s.ReadAsync(buf, ct)) > 0) h.AppendData(buf, 0, n);
        return Convert.ToHexString(h.GetHashAndReset()).ToLowerInvariant();
    }

    bool HasSpace(string dir, long need)
    {
        if (FreeSpaceOverride != null) return FreeSpaceOverride(dir) - need >= MinFreeAfter;
        try { var root = Path.GetPathRoot(Path.GetFullPath(dir)); return new DriveInfo(root!).AvailableFreeSpace - need >= MinFreeAfter; }
        catch { return true; } // ölçülemiyorsa engelleme
    }
    static void TryDelete(string p) { try { if (File.Exists(p)) File.Delete(p); } catch { } }
    static string Str(JsonElement e, string n) => e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
    static string Trunc(string s, int n) => s.Length <= n ? s : s[..n];
    static string Clean(string? s) => Regex.Replace(s ?? "", @"[\u0000-\u001f]", " ").Trim() is { Length: > 0 } t ? Trunc(t, 200) : "Bilinmeyen hata";

    // Tamamlanmış ama sonucu bildirilemeyen aktarımlar için küçük yerel defter (anahtar içermez).
    (string sha, string saved)? LedgerGet(string dir, string id)
    {
        lock (ledgerLock)
        {
            try
            {
                var p = Path.Combine(dir, ".labora-ledger.json");
                if (!File.Exists(p)) return null;
                var d = JsonSerializer.Deserialize<Dictionary<string, string[]>>(File.ReadAllText(p));
                if (d != null && d.TryGetValue(id, out var v) && v.Length == 2 && File.Exists(Path.Combine(dir, v[1]))) return (v[0], v[1]);
            }
            catch { }
            return null;
        }
    }
    void LedgerPut(string dir, string id, string sha, string saved)
    {
        lock (ledgerLock)
        {
            try
            {
                var p = Path.Combine(dir, ".labora-ledger.json");
                var d = File.Exists(p) ? JsonSerializer.Deserialize<Dictionary<string, string[]>>(File.ReadAllText(p)) ?? new() : new();
                d[id] = new[] { sha, saved };
                if (d.Count > 200) foreach (var k in d.Keys.Take(d.Count - 200).ToList()) d.Remove(k);
                var tmp = p + ".tmp";
                File.WriteAllText(tmp, JsonSerializer.Serialize(d));
                File.Move(tmp, p, true);
            }
            catch { }
        }
    }
}
