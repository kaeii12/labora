// Labora v0.6.1 adayı — Öğretmen ekranı yayını (öğrenci tarafı, SALT OKUNUR) + yüksek kaliteli izleme.
// Program.cs'ten yalnızca: HandleCommand içindeki 3 case (BroadcastCommand), CaptureScreen(bool hi) ve bekleme süresi.
// Yayın, mevcut kontrol WebSocket'inden (kilit/güç/mesaj) AYRI bir bağlantıdan (/ws/broadcast/watch) alınır; asıl kanal etkilenmez.
// Öğrenci hiçbir veri göndermez; pencere girdi aygıtlarını ele geçirmez; kilit ekranı (TopMost) yayının üstünü kaplar.
using System.Drawing;
using System.Net.WebSockets;
using System.Text.Json;
using System.Windows.Forms;

partial class AgentForm
{
    BroadcastForm? broadcastForm;
    string? broadcastSession;     // şu an izlenen oturum
    string? closedBySession;      // öğrencinin kapattığı oturum (tekrar açılmaz)
    CancellationTokenSource? broadcastCts;
    ClientWebSocket? broadcastWs;
    long watchUntilTicks;         // yüksek kaliteli izleme bitiş zamanı (UTC ticks)

    /// <summary>Öğretmen bu öğrencinin ekranını büyütmüşse kısa süre daha büyük/sık kare gönderilir (45 sn sonra kendiliğinden biter).</summary>
    bool HiQualityActive => DateTime.UtcNow.Ticks < Interlocked.Read(ref watchUntilTicks);

    static bool ValidSessionId(string? s) => s != null && s.Length == 48 && s.All(c => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'));

    /// <summary>WebSocket thread'inden çağrılır; JSON değerlerini hemen okur, işi arka plana/UI'ye bırakır.</summary>
    void BroadcastCommand(string type, JsonElement m)
    {
        switch (type)
        {
            case "teacher.watch":
                if (m.TryGetProperty("on", out var on) && on.ValueKind is JsonValueKind.True or JsonValueKind.False)
                    Interlocked.Exchange(ref watchUntilTicks, on.GetBoolean() ? DateTime.UtcNow.AddSeconds(45).Ticks : 0);
                break;

            case "teacher.broadcastStart":
            {
                var id = m.TryGetProperty("sessionId", out var s) && s.ValueKind == JsonValueKind.String ? s.GetString() : null;
                var title = m.TryGetProperty("title", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() ?? "" : "";
                if (!ValidSessionId(id)) return;
                UI(() => StartBroadcast(id!, title));
                break;
            }

            case "teacher.broadcastStop":
            {
                var id = m.TryGetProperty("sessionId", out var s) && s.ValueKind == JsonValueKind.String ? s.GetString() : null;
                UI(() => { if (id == broadcastSession) StopBroadcast("Öğretmen yayını bitirdi."); });
                break;
            }
        }
    }

    void StartBroadcast(string sessionId, string title)   // UI thread
    {
        if (sessionId == broadcastSession || sessionId == closedBySession) return;   // tekrarlayan bildirim / öğrencinin kapattığı oturum
        if (broadcastSession != null) StopBroadcast("");                              // eski oturum varsa temizle
        broadcastSession = sessionId;
        broadcastCts = new CancellationTokenSource();
        var form = new BroadcastForm();
        broadcastForm = form;
        form.StudentClosed += () =>
        {
            if (broadcastSession == sessionId) { closedBySession = sessionId; broadcastSession = null; }
            broadcastCts?.Cancel();
            _ = CloseBroadcastWsAsync("student-closed");   // sunucu 'öğrenci kapattı' bilsin, tekrar zorlamasın
            Log("Öğretmen yayını öğrenci tarafından kapatıldı.");
        };
        form.FormClosed += (_, _) => { if (broadcastForm == form) broadcastForm = null; };
        form.Show();
        form.BringToFront();
        Log("Öğretmen ekran yayını başladı" + (string.IsNullOrWhiteSpace(title) ? "." : ": " + title));
        var ct = broadcastCts.Token;
        _ = Task.Run(() => WatchLoopAsync(sessionId, form, ct));
    }

    void StopBroadcast(string message)   // UI thread
    {
        broadcastSession = null;
        try { broadcastCts?.Cancel(); } catch { /* zaten bitti */ }
        _ = CloseBroadcastWsAsync("agent-stop");
        var f = broadcastForm; broadcastForm = null;
        if (f != null && !f.IsDisposed) f.CloseFromAgent();
        if (!string.IsNullOrEmpty(message)) Log(message);
    }

    /// <summary>Bekleyen ReceiveAsync'i iptal ETMEDEN (iptal soketi 'Aborted' yapar) nazikçe kapatır; kapanış nedeni sunucuya gider.</summary>
    async Task CloseBroadcastWsAsync(string reason)
    {
        var w = broadcastWs;
        if (w == null || w.State != WebSocketState.Open) return;
        try { using var c = new CancellationTokenSource(2000); await w.CloseAsync(WebSocketCloseStatus.NormalClosure, reason, c.Token); }
        catch { /* bağlantı zaten kopuk */ }
    }

    Uri WatchUri(string sessionId)
    {
        var u = new Uri(config.ServerUrl);
        return new UriBuilder(u) { Path = "/ws/broadcast/watch", Query = $"session={sessionId}&device={Uri.EscapeDataString(config.DeviceId)}", Fragment = "" }.Uri;
    }

    async Task WatchLoopAsync(string sessionId, BroadcastForm form, CancellationToken ct)
    {
        int failures = 0;
        while (!ct.IsCancellationRequested && broadcastSession == sessionId)
        {
            using var ws = new ClientWebSocket();
            try
            {
                ws.Options.SetRequestHeader("x-agent-key", config.PairingKey);
                await ws.ConnectAsync(WatchUri(sessionId), ct);
                broadcastWs = ws;
                failures = 0;
                form.SetStatus("");
                bool ended = await ReceiveBroadcastAsync(ws, form, stop.Token);   // iptal, soketi bozar: kapatma CloseBroadcastWsAsync ile yapılır
                if (ended) { UI(() => { if (broadcastSession == sessionId) StopBroadcast("Yayın sona erdi."); }); return; }
            }
            catch (OperationCanceledException) { }
            catch (Exception) { failures++; }
            finally { if (ReferenceEquals(broadcastWs, ws)) broadcastWs = null; }
            if (ct.IsCancellationRequested || broadcastSession != sessionId) return;
            if (failures >= 20) { UI(() => { if (broadcastSession == sessionId) StopBroadcast("Yayına bağlanılamadı."); }); return; }
            form.SetStatus("Bağlantı koptu, yeniden bağlanılıyor…");
            try { await Task.Delay(3000, ct); } catch (OperationCanceledException) { return; }
        }
    }

    /// <returns>true: sunucu yayının bittiğini bildirdi</returns>
    async Task<bool> ReceiveBroadcastAsync(ClientWebSocket ws, BroadcastForm form, CancellationToken ct)
    {
        var buf = new byte[64 * 1024];
        using var acc = new MemoryStream();
        const int MaxMessage = 3 * 1024 * 1024;
        while (ws.State == WebSocketState.Open && !ct.IsCancellationRequested)
        {
            acc.SetLength(0);
            ValueWebSocketReceiveResult r;
            do
            {
                r = await ws.ReceiveAsync(buf.AsMemory(), ct);
                if (r.MessageType == WebSocketMessageType.Close) return false;
                if (acc.Length + r.Count > MaxMessage) return false;       // beklenmedik büyük mesaj: bağlantıyı bırak (yeniden denenir)
                acc.Write(buf, 0, r.Count);
            }
            while (!r.EndOfMessage);

            if (r.MessageType == WebSocketMessageType.Text)
            {
                try
                {
                    using var doc = JsonDocument.Parse(acc.ToArray());
                    if (doc.RootElement.TryGetProperty("type", out var t) && t.GetString() == "end") return true;
                }
                catch (JsonException) { }
                continue;
            }

            // İkili: JPEG kare. Çözme arka planda; UI'ye hazır Bitmap verilir (bozuk kare yok sayılır).
            Bitmap? bmp = null;
            try
            {
                using var ms = new MemoryStream(acc.ToArray());
                using var img = Image.FromStream(ms);
                bmp = new Bitmap(img);
            }
            catch { bmp?.Dispose(); continue; }
            form.PostFrame(bmp);
        }
        return false;
    }
}

/// <summary>Yalnızca görüntüler; giriş aygıtı olayı işlemez, hiçbir şey göndermez.</summary>
sealed class BroadcastForm : Form
{
    readonly PictureBox pic = new() { Dock = DockStyle.Fill, SizeMode = PictureBoxSizeMode.Zoom, BackColor = Color.Black };
    readonly Label status = new() { Dock = DockStyle.Bottom, Height = 26, ForeColor = Color.White, BackColor = Color.FromArgb(29, 53, 84), TextAlign = ContentAlignment.MiddleCenter, Text = "Yayın bekleniyor…" };
    Bitmap? pending;
    bool queued, agentClosing;
    public event Action? StudentClosed;

    public BroadcastForm()
    {
        Text = "Labora — Öğretmen Ekranı";
        Width = 1024; Height = 620;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.Black;
        Controls.Add(pic);
        Controls.Add(status);
        pic.DoubleClick += (_, _) => WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
    }

    public void SetStatus(string text)
    {
        if (IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke(new Action(() => { status.Text = text; status.Visible = text.Length > 0; })); } catch (InvalidOperationException) { }
    }

    /// <summary>Herhangi bir thread'den; yetişemeyen eski kare atılır (UI kuyruğu şişmez).</summary>
    public void PostFrame(Bitmap bmp)
    {
        Bitmap? old;
        lock (this) { old = pending; pending = bmp; if (queued) { old?.Dispose(); return; } queued = true; }
        old?.Dispose();
        if (IsDisposed || !IsHandleCreated) { lock (this) { queued = false; pending?.Dispose(); pending = null; } return; }
        try { BeginInvoke(new Action(ShowPending)); } catch (InvalidOperationException) { lock (this) { queued = false; } }
    }

    void ShowPending()
    {
        Bitmap? b;
        lock (this) { b = pending; pending = null; queued = false; }
        if (b == null) return;
        var prev = pic.Image; pic.Image = b; prev?.Dispose();
        if (status.Visible && status.Text.StartsWith("Yayın bekleniyor")) status.Visible = false;
    }

    public void CloseFromAgent() { agentClosing = true; Close(); }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!agentClosing && e.CloseReason == CloseReason.UserClosing) StudentClosed?.Invoke();
        base.OnFormClosing(e);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        lock (this) { pending?.Dispose(); pending = null; }
        pic.Image?.Dispose(); pic.Image = null;
        base.OnFormClosed(e);
    }
}
