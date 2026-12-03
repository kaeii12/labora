// Labora v0.6.1 adayı — Sınıf araçları (öğrenci tarafı): site/uygulama kısıtlama, anket penceresi, USB takıldı uyarısı.
// Program.cs'ten yalnızca: HandleCommand içinde ClassToolsCommand, ana döngüde FlushClassTools, açılışta StartClassTools,
// kapanışta ShutdownClassTools. Yönetici hakkı GEREKTİRMEZ (HKCU). Zorlama caydırıcıdır; öğrenci proxy'yi elle kapatabilir.
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Win32;

partial class AgentForm
{
    // ---- giden mesaj kuyruğu (WebSocket yalnızca ana döngüden yazılır) ----
    readonly ConcurrentQueue<object> ctOutbox = new();
    bool ctStarted;
    System.Windows.Forms.Timer? ctTimer;

    static readonly string[] CtProtectedApps = { "explorer", "winlogon", "csrss", "svchost", "lsass", "services", "wininit", "smss", "dwm", "system", "idle",
        "sinifagent", "taskhostw", "sihost", "ctfmon", "fontdrvhost", "conhost", "runtimebroker", "searchhost", "startmenuexperiencehost",
        "textinputhost", "shellexperiencehost", "securityhealthservice", "msmpeng", "dllhost", "lsm", "registry" };

    // kısıtlama durumu
    RestrictProxy? rxProxy;
    string? rxSession;
    DateTime rxEndsUtc;
    string[] rxApps = Array.Empty<string>();
    RestrictBanner? rxBanner;
    DateTime rxLastReport, rxLastBlockedFlush;
    string rxStateSent = "";
    int rxTamper;
    readonly ConcurrentDictionary<string, int> rxAppKills = new();
    static string RxMarkerPath => Path.Combine(AppContext.BaseDirectory, "restrict-state.json");
    const string InetKey = @"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

    [DllImport("wininet.dll", SetLastError = true)]
    static extern bool InternetSetOption(IntPtr h, int opt, IntPtr buf, int len);
    static void RxNotifyWinInet()
    {
        try { InternetSetOption(IntPtr.Zero, 39, IntPtr.Zero, 0); InternetSetOption(IntPtr.Zero, 37, IntPtr.Zero, 0); } catch { }
    }

    /// <summary>Bağlantı kurulunca bir kez çağrılır (idempotent). Önceki çalışmadan kalmış proxy ayarını geri alır, USB izlemeyi başlatır.</summary>
    void StartClassTools()
    {
        if (ctStarted) return;
        ctStarted = true;
        try { RxRestoreFromMarker(); } catch (Exception ex) { Log("Kısıtlama temizliği: " + ex.Message); }
        ctTimer = new System.Windows.Forms.Timer { Interval = 2000 };
        ctTimer.Tick += (_, _) => { try { ClassToolsTick(); } catch (Exception ex) { Log("Sınıf araçları: " + ex.Message); } };
        ctTimer.Start();
        UsbSnapshot();
    }

    void ShutdownClassTools()
    {
        try { RxStop(); } catch { }
        try { ctTimer?.Stop(); } catch { }
    }

    /// <summary>WebSocket thread'inden: değerleri hemen okur, işi UI thread'ine bırakır.</summary>
    void ClassToolsCommand(string type, JsonElement m)
    {
        string? Str(string n) => m.TryGetProperty(n, out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() : null;
        string[] Arr(string n, int max, int maxLen)
        {
            if (!m.TryGetProperty(n, out var e) || e.ValueKind != JsonValueKind.Array) return Array.Empty<string>();
            return e.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString() ?? "")
                .Where(s => s.Length > 0 && s.Length <= maxLen).Take(max).ToArray();
        }
        switch (type)
        {
            case "teacher.restrictApply":
            {
                var sid = Str("sessionId");
                int rem = m.TryGetProperty("remainingSec", out var r) && r.ValueKind == JsonValueKind.Number ? r.GetInt32() : 0;
                if (string.IsNullOrEmpty(sid) || sid.Length > 64 || rem < 1 || rem > 8 * 3600 + 60) return;
                var sites = Arr("sites", 400, 253).Where(s => !s.Contains('/') && !s.Contains(' ')).ToArray();
                var apps = Arr("apps", 50, 60).Select(a => a.ToLowerInvariant()).Where(a => !CtProtectedApps.Contains(a)).ToArray();
                UI(() => RxApply(sid!, rem, sites, apps));
                break;
            }
            case "teacher.restrictClear":
            {
                var sid = Str("sessionId");
                UI(() => { if (rxSession == null || sid == rxSession) RxStop(); });
                break;
            }
            case "teacher.pollOpen":
            {
                var pid = Str("pollId"); var q = Str("question");
                int rem = m.TryGetProperty("remainingSec", out var r) && r.ValueKind == JsonValueKind.Number ? r.GetInt32() : 60;
                bool multi = m.TryGetProperty("multi", out var mu) && mu.ValueKind == JsonValueKind.True;
                var opts = Arr("options", 8, 100);
                if (string.IsNullOrEmpty(pid) || pid.Length > 64 || string.IsNullOrEmpty(q) || opts.Length < 2) return;
                string? imgTok = null;
                if (m.TryGetProperty("image", out var im) && im.ValueKind == JsonValueKind.Object
                    && im.TryGetProperty("token", out var tk) && tk.ValueKind == JsonValueKind.String)
                {
                    var t = tk.GetString() ?? "";
                    if (t.Length == 48 && t.All(c => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) imgTok = t;
                }
                UI(() => PollShow(pid!, q!, opts, multi, rem, imgTok));
                break;
            }
            case "teacher.pollClose":
            case "teacher.pollVoted":
            {
                var pid = Str("pollId");
                bool voted = type == "teacher.pollVoted";
                UI(() => PollHide(pid, voted));
                break;
            }
        }
    }

    // =============== Kısıtlama ===============
    void RxApply(string sid, int remainingSec, string[] sites, string[] apps)
    {
        rxEndsUtc = DateTime.UtcNow.AddSeconds(remainingSec);
        if (rxSession == sid && rxProxy != null) { rxProxy.SetRules(sites); rxApps = apps; return; } // aynı oturum yenilemesi
        if (rxSession != null) RxStop();
        string serverHost = "";
        try { serverHost = new Uri(config.ServerUrl).Host; } catch { }
        try
        {
            var inet = Registry.CurrentUser.OpenSubKey(InetKey, writable: true);
            if (inet == null) { RxReport(sid, "failed", "registry"); return; }
            // Zaten başka bir proxy/PAC ayarı varsa çakışmamak için uygulamayız (sunucuya "failed" bildirilir).
            var pe = inet.GetValue("ProxyEnable");
            var ps = inet.GetValue("ProxyServer") as string ?? "";
            var pac = inet.GetValue("AutoConfigURL") as string ?? "";
            bool enabled = pe is int i && i == 1;
            if ((enabled && ps.Length > 0 && !ps.StartsWith("127.0.0.1:")) || pac.Length > 0)
            {
                inet.Dispose(); rxSession = null; RxReport(sid, "failed", "upstream-proxy"); return;
            }
            var proxy = new RestrictProxy(new[] { serverHost });
            proxy.SetRules(sites); proxy.Start();
            var saved = new Dictionary<string, object?>
            {
                ["ProxyEnable"] = inet.GetValue("ProxyEnable"), ["ProxyServer"] = inet.GetValue("ProxyServer"),
                ["ProxyOverride"] = inet.GetValue("ProxyOverride")
            };
            File.WriteAllText(RxMarkerPath, JsonSerializer.Serialize(new
            {
                session = sid, ours = "127.0.0.1:" + proxy.Port,
                hadEnable = saved["ProxyEnable"] != null, enable = saved["ProxyEnable"] as int? ?? 0,
                hadServer = saved["ProxyServer"] != null, server = saved["ProxyServer"] as string,
                hadOverride = saved["ProxyOverride"] != null, over = saved["ProxyOverride"] as string
            }));
            inet.SetValue("ProxyServer", "127.0.0.1:" + proxy.Port, RegistryValueKind.String);
            inet.SetValue("ProxyOverride", "<local>", RegistryValueKind.String);
            inet.SetValue("ProxyEnable", 1, RegistryValueKind.DWord);
            inet.Dispose();
            RxNotifyWinInet();
            rxProxy = proxy; rxSession = sid; rxApps = apps; rxTamper = 0; rxAppKills.Clear();
            rxLastReport = DateTime.MinValue; rxLastBlockedFlush = DateTime.UtcNow; rxStateSent = "";
            if (rxBanner == null || rxBanner.IsDisposed) rxBanner = new RestrictBanner();
            rxBanner.Show();
            Log("Öğretmen kısıtlaması başladı (" + sites.Length + " site, " + apps.Length + " uygulama).");
            RxReport(sid, "applied", "");
            ClassToolsTick();
        }
        catch (Exception ex)
        {
            Log("Kısıtlama uygulanamadı: " + ex.Message);
            try { RxRestoreFromMarker(); } catch { }
            try { rxProxy?.Dispose(); } catch { }
            rxProxy = null; rxSession = null;
            RxReport(sid, "failed", "error");
        }
    }

    void RxReport(string sid, string state, string detail)
    {
        ctOutbox.Enqueue(new { type = "agent.restrictState", sessionId = sid, state, detail });
        rxLastReport = DateTime.UtcNow;
    }

    /// <summary>Kaydedilmiş özgün proxy ayarlarını geri yazar; yalnızca ayar hâlâ bizimkiyse dokunur.</summary>
    void RxRestoreFromMarker()
    {
        if (!File.Exists(RxMarkerPath)) return;
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(RxMarkerPath));
            var r = doc.RootElement;
            string ours = r.GetProperty("ours").GetString() ?? "";
            using var inet = Registry.CurrentUser.OpenSubKey(InetKey, writable: true);
            if (inet != null && (inet.GetValue("ProxyServer") as string) == ours)
            {
                if (r.GetProperty("hadServer").GetBoolean()) inet.SetValue("ProxyServer", r.GetProperty("server").GetString() ?? "", RegistryValueKind.String);
                else inet.DeleteValue("ProxyServer", false);
                if (r.GetProperty("hadOverride").GetBoolean()) inet.SetValue("ProxyOverride", r.GetProperty("over").GetString() ?? "", RegistryValueKind.String);
                else inet.DeleteValue("ProxyOverride", false);
                if (r.GetProperty("hadEnable").GetBoolean()) inet.SetValue("ProxyEnable", r.GetProperty("enable").GetInt32(), RegistryValueKind.DWord);
                else inet.DeleteValue("ProxyEnable", false);
                RxNotifyWinInet();
            }
        }
        finally { try { File.Delete(RxMarkerPath); } catch { } }
    }

    void RxStop()
    {
        var sid = rxSession;
        try { RxRestoreFromMarker(); } catch (Exception ex) { Log("Proxy ayarı geri alınamadı: " + ex.Message); }
        try { rxProxy?.Dispose(); } catch { }
        rxProxy = null; rxSession = null; rxApps = Array.Empty<string>();
        try { rxBanner?.Hide(); } catch { }
        if (sid != null) { ctOutbox.Enqueue(new { type = "agent.restrictState", sessionId = sid, state = "cleared", detail = "" }); Log("Öğretmen kısıtlaması kaldırıldı."); }
    }

    void RxTick()
    {
        if (rxSession == null || rxProxy == null) return;
        var now = DateTime.UtcNow;
        if (now >= rxEndsUtc) { RxStop(); return; } // sunucu ulaşılamasa bile süre dolunca kendiliğinden kalkar
        rxBanner?.SetRemaining(rxEndsUtc - now);
        // proxy ayarını öğrenci değiştirdiyse yeniden uygula (caydırıcı); saymak için raporlanır
        try
        {
            using var inet = Registry.CurrentUser.OpenSubKey(InetKey, writable: true);
            if (inet != null && ((inet.GetValue("ProxyServer") as string) != "127.0.0.1:" + rxProxy.Port || !(inet.GetValue("ProxyEnable") is int e && e == 1)))
            {
                inet.SetValue("ProxyServer", "127.0.0.1:" + rxProxy.Port, RegistryValueKind.String);
                inet.SetValue("ProxyOverride", "<local>", RegistryValueKind.String);
                inet.SetValue("ProxyEnable", 1, RegistryValueKind.DWord);
                RxNotifyWinInet(); rxTamper++;
            }
        }
        catch { }
        // yasaklı uygulamaları kapat
        foreach (var a in rxApps)
        {
            try
            {
                foreach (var p in Process.GetProcessesByName(a))
                {
                    try { if (p.Id == Environment.ProcessId) continue; p.Kill(); rxAppKills.AddOrUpdate("uygulama:" + a, 1, (_, v) => v + 1); } catch { } finally { p.Dispose(); }
                }
            }
            catch { }
        }
        if ((now - rxLastBlockedFlush).TotalSeconds >= 5)
        {
            rxLastBlockedFlush = now;
            var items = new List<object>();
            foreach (var kv in rxProxy.DrainBlocked()) items.Add(new { domain = kv.Key, count = kv.Value });
            foreach (var k in rxAppKills.Keys.ToArray()) if (rxAppKills.TryRemove(k, out var c) && c > 0) items.Add(new { domain = k, count = c });
            if (rxTamper > 0) { items.Add(new { domain = "proxy-ayari-degistirildi", count = rxTamper }); rxTamper = 0; }
            if (items.Count > 0) ctOutbox.Enqueue(new { type = "agent.restrictBlocked", sessionId = rxSession, items = items.Take(50).ToArray() });
        }
        if ((now - rxLastReport).TotalSeconds >= 8) RxReport(rxSession!, "applied", "");
    }

    // =============== Anket ===============
    PollForm? pollForm;
    string? pollIdDone; // oy verilen/atlanan anket tekrar açılmasın

    bool pollLoading;

    /// <summary>Anket görselini tek kullanımlık anahtarla indirir (en fazla 1,5 MB). Başarısızsa null: anket görselsiz gösterilir.</summary>
    async Task<Image?> PollDownloadImage(string pid, string token)
    {
        try
        {
            var wsUri = new Uri(config.ServerUrl);
            var url = new UriBuilder(wsUri) { Scheme = wsUri.Scheme == "wss" ? "https" : "http", Path = "/api/poll-image/" + pid, Query = "t=" + token, Fragment = "" }.Uri;
            using var http = FileService.CreateHttp();
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            using var resp = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            if (!resp.IsSuccessStatusCode || (resp.Content.Headers.ContentLength ?? 0) > 1_500_000) return null;
            var bytes = await resp.Content.ReadAsByteArrayAsync(cts.Token);
            if (bytes.Length > 1_500_000 || bytes.Length < 100) return null;
            using var ms = new MemoryStream(bytes);
            using var raw = Image.FromStream(ms);
            return new Bitmap(raw); // akıştan bağımsız kopya
        }
        catch { return null; }
    }

    void PollShow(string pid, string q, string[] opts, bool multi, int remainingSec, string? imageToken)
    {
        if (pid == pollIdDone) return;
        if (pollForm is { IsDisposed: false } || pollLoading) return; // zaten açık / yükleniyor
        if (imageToken != null)
        {
            pollLoading = true;
            _ = Task.Run(async () =>
            {
                var img = await PollDownloadImage(pid, imageToken);
                UI(() => { pollLoading = false; if (pid != pollIdDone && !(pollForm is { IsDisposed: false })) PollOpenForm(pid, q, opts, multi, remainingSec, img, true); else img?.Dispose(); });
            });
            return;
        }
        PollOpenForm(pid, q, opts, multi, remainingSec, null, false);
    }

    void PollOpenForm(string pid, string q, string[] opts, bool multi, int remainingSec, Image? image, bool imageWanted)
    {
        pollForm = new PollForm(pid, q, opts, multi, remainingSec, image, imageWanted && image == null);
        pollForm.Voted += choices => { pollIdDone = pid; ctOutbox.Enqueue(new { type = "agent.pollVote", pollId = pid, choices }); };
        pollForm.Dismissed += () => { pollIdDone = pid; ctOutbox.Enqueue(new { type = "agent.pollDismiss", pollId = pid }); };
        pollForm.Show();
    }

    void PollHide(string? pid, bool voted)
    {
        if (pollForm is { IsDisposed: false } f && (pid == null || f.PollId == pid))
        {
            if (voted) f.ShowThanksAndClose(); else f.ForceClose();
        }
        if (pid != null) pollIdDone = pid;
    }

    // =============== USB uyarısı (yalnızca bildirim) ===============
    HashSet<string> usbKnown = new();
    DateTime usbLastCheck;

    static IEnumerable<DriveInfo> RemovableDrives()
    {
        DriveInfo[] all; try { all = DriveInfo.GetDrives(); } catch { yield break; }
        foreach (var d in all)
        {
            bool ok = false;
            try { ok = d.DriveType == DriveType.Removable && d.IsReady; } catch { }
            if (ok) yield return d;
        }
    }

    void UsbSnapshot()
    {
        try { usbKnown = RemovableDrives().Select(d => d.Name).ToHashSet(StringComparer.OrdinalIgnoreCase); } catch { }
        usbLastCheck = DateTime.UtcNow;
    }

    void UsbTick()
    {
        if ((DateTime.UtcNow - usbLastCheck).TotalSeconds < 3) return;
        usbLastCheck = DateTime.UtcNow;
        var now = new Dictionary<string, DriveInfo>(StringComparer.OrdinalIgnoreCase);
        foreach (var d in RemovableDrives()) now[d.Name] = d;
        foreach (var kv in now)
            if (!usbKnown.Contains(kv.Key))
            {
                string label = ""; long mb = 0;
                try { label = kv.Value.VolumeLabel ?? ""; mb = kv.Value.TotalSize / (1024 * 1024); } catch { }
                ctOutbox.Enqueue(new { type = "agent.usb", action = "inserted", drive = kv.Key, label, sizeMb = mb });
                Log("USB takıldı: " + kv.Key);
            }
        foreach (var k in usbKnown) if (!now.ContainsKey(k)) ctOutbox.Enqueue(new { type = "agent.usb", action = "removed", drive = k });
        usbKnown = now.Keys.ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    void ClassToolsTick()
    {
        RxTick();
        UsbTick();
    }

    /// <summary>Ana döngüden (WebSocket'e yazan tek thread) çağrılır; kuyruktaki mesajları gönderir.</summary>
    async Task FlushClassTools(ClientWebSocket ws, CancellationToken ct)
    {
        int n = 0;
        while (n++ < 30 && ctOutbox.TryDequeue(out var o))
            await SendJson(ws, o, ct);
    }
}

/// <summary>Kısıtlama sürerken ekranın köşesinde küçük, tıklamayı çalmayan bilgi etiketi.</summary>
sealed class RestrictBanner : Form
{
    readonly Label lbl = new() { AutoSize = true, ForeColor = Color.White, Font = new Font("Segoe UI", 9f, FontStyle.Bold), Padding = new Padding(8, 4, 8, 4) };
    public RestrictBanner()
    {
        FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(180, 40, 40); AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink;
        Controls.Add(lbl); lbl.Text = "Öğretmen kısıtlaması aktif";
        var wa = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1280, 720);
        Location = new Point(wa.Right - 260, wa.Top + 4);
    }
    protected override bool ShowWithoutActivation => true;
    protected override CreateParams CreateParams { get { var cp = base.CreateParams; cp.ExStyle |= 0x08000000 | 0x80; return cp; } } // NOACTIVATE | TOOLWINDOW
    public void SetRemaining(TimeSpan t) { lbl.Text = "Öğretmen kısıtlaması aktif — kalan " + (int)t.TotalMinutes + ":" + t.Seconds.ToString("00"); }
}

/// <summary>Öğretmenin açtığı anket penceresi. Oy bilgisayar bazlıdır; gönderilince değiştirilemez.</summary>
sealed class PollForm : Form
{
    public string PollId { get; }
    public event Action<int[]>? Voted;
    public event Action? Dismissed;
    readonly List<ButtonBase> boxes = new();
    readonly Button send = new() { Text = "Gönder", Width = 110, Height = 32, Enabled = false };
    readonly Button skip = new() { Text = "Şimdi değil", Width = 110, Height = 32 };
    readonly Label info = new() { AutoSize = true, ForeColor = Color.DimGray };
    readonly System.Windows.Forms.Timer timer = new() { Interval = 1000 };
    DateTime endsUtc; bool done;

    Image? pic;

    public PollForm(string pid, string question, string[] options, bool multi, int remainingSec, Image? image = null, bool imageFailed = false)
    {
        PollId = pid; endsUtc = DateTime.UtcNow.AddSeconds(Math.Max(1, remainingSec));
        Text = "Anket"; FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false; MinimizeBox = false; ShowInTaskbar = true;
        TopMost = true; StartPosition = FormStartPosition.CenterScreen; Font = new Font("Segoe UI", 11f);
        pic = image;
        int W = image != null ? 760 : 520;
        ClientSize = new Size(W, 150 + options.Length * 34 + (image != null ? 292 : imageFailed ? 22 : 0));
        var q = new Label { Text = question, Left = 16, Top = 14, Width = W - 32, Height = 62, Font = new Font("Segoe UI", 12.5f, FontStyle.Bold) };
        Controls.Add(q);
        int y = 82;
        if (image != null)
        {
            var pb = new PictureBox { Image = image, SizeMode = PictureBoxSizeMode.Zoom, Left = 16, Top = y, Width = W - 32, Height = 264, BorderStyle = BorderStyle.FixedSingle, BackColor = Color.White, Cursor = Cursors.Hand };
            pb.Click += (_, _) => ShowFullImage(image);
            Controls.Add(pb); y += 276;
            var hint = new Label { Text = "Büyütmek için resme tıklayın", AutoSize = true, ForeColor = Color.DimGray, Font = new Font("Segoe UI", 8.5f), Left = 18, Top = y - 10 };
            Controls.Add(hint); y += 12;
        }
        else if (imageFailed)
        {
            Controls.Add(new Label { Text = "(Soru görseli yüklenemedi)", AutoSize = true, ForeColor = Color.Firebrick, Left = 18, Top = y - 6, Font = new Font("Segoe UI", 9f) }); y += 20;
        }
        foreach (var o in options)
        {
            ButtonBase b = multi ? new CheckBox() : new RadioButton();
            b.Text = o; b.Left = 24; b.Top = y; b.Width = W - 50; b.Height = 30; y += 34;
            if (b is CheckBox cb) cb.CheckedChanged += (_, _) => Sync(); else ((RadioButton)b).CheckedChanged += (_, _) => Sync();
            boxes.Add(b); Controls.Add(b);
        }
        info.Left = 16; info.Top = y + 14; Controls.Add(info);
        send.Left = ClientSize.Width - 250; send.Top = y + 8; skip.Left = ClientSize.Width - 130; skip.Top = y + 8;
        Controls.Add(send); Controls.Add(skip);
        send.Click += (_, _) =>
        {
            var ch = boxes.Select((b, i) => (b, i)).Where(t => t.b is CheckBox c ? c.Checked : ((RadioButton)t.b).Checked).Select(t => t.i).ToArray();
            if (ch.Length == 0) return;
            done = true; Voted?.Invoke(ch); ShowThanksAndClose();
        };
        skip.Click += (_, _) => { done = true; Dismissed?.Invoke(); Close(); };
        FormClosing += (_, e) => { if (!done && e.CloseReason == CloseReason.UserClosing) { done = true; Dismissed?.Invoke(); } timer.Stop(); };
        FormClosed += (_, _) => { try { pic?.Dispose(); } catch { } };
        timer.Tick += (_, _) =>
        {
            var left = endsUtc - DateTime.UtcNow;
            if (left <= TimeSpan.Zero) { ForceClose(); return; }
            info.Text = "Kalan süre: " + (int)left.TotalMinutes + ":" + left.Seconds.ToString("00");
        };
        timer.Start();
    }

    void ShowFullImage(Image im)
    {
        var wa = Screen.FromControl(this).WorkingArea;
        var f = new Form { Text = "Soru görseli", TopMost = true, StartPosition = FormStartPosition.CenterScreen, ShowInTaskbar = false, Size = new Size((int)(wa.Width * 0.9), (int)(wa.Height * 0.9)), BackColor = Color.White };
        f.Controls.Add(new PictureBox { Image = im, SizeMode = PictureBoxSizeMode.Zoom, Dock = DockStyle.Fill, Cursor = Cursors.Hand });
        f.Controls[0].Click += (_, _) => f.Close();
        f.Show(this);
    }

    void Sync() { send.Enabled = boxes.Any(b => b is CheckBox c ? c.Checked : ((RadioButton)b).Checked); }

    public void ShowThanksAndClose()
    {
        done = true; timer.Stop();
        foreach (Control c in Controls) c.Visible = false;
        var l = new Label { Text = "Oyunuz alındı. Teşekkürler!", AutoSize = false, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Segoe UI", 14f, FontStyle.Bold) };
        Controls.Add(l);
        var t = new System.Windows.Forms.Timer { Interval = 1500 }; t.Tick += (_, _) => { t.Stop(); t.Dispose(); if (!IsDisposed) Close(); }; t.Start();
    }

    public void ForceClose() { done = true; if (!IsDisposed) Close(); }
}
