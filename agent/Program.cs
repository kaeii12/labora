using System.Net.Http;
using System.Security.Cryptography;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;

// v0.7: tek kopya koruması. Kilit alınamazsa (başka kopya çalışıyor ya da başka Windows kullanıcısının kopyası) sessizce kapanır.
// Agent çökerse Windows kilidi kendiliğinden bırakır.
System.Threading.Mutex? singleInstance = null;
try
{
    singleInstance = new System.Threading.Mutex(true, @"Global\LaboraAgentSingleton", out bool firstInstance);
    if (!firstInstance) return;
}
catch (UnauthorizedAccessException)
{
    return; // kilit başka bir kullanıcı oturumunda açık
}

ApplicationConfiguration.Initialize();
Application.Run(new AgentForm());
GC.KeepAlive(singleInstance);

class AgentConfig
{
    public string ServerUrl { get; set; } = "";
    public string DeviceId { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public string PairingKey { get; set; } = "";
    public int CaptureIntervalMs { get; set; } = 2000;
    public bool EnableAutoPairing { get; set; } = false;

    // v0.6.0: boşsa varsayılan Belgelerim\Labora\GelenDosyalar. Doluysa mutlak yol olmalı.
    public string IncomingFolder { get; set; } = "";

    // Varsayılan kapalı. Kilit zaten 10 dk sonra kendiliğinden açılır
    // ve sunucu bağlantısı kopunca açılır. Sadece test için true yapın.
    public bool AllowEmergencyUnlock { get; set; } = false;
}

class LockOverlay : Form
{
    readonly Label message = new()
    {
        Dock = DockStyle.Fill,
        ForeColor = Color.White,
        Font = new Font("Segoe UI", 32, FontStyle.Bold),
        TextAlign = ContentAlignment.MiddleCenter
    };

    readonly bool allowEmergencyUnlock;
    bool allowClose;

    public event Action? EmergencyUnlock;

    public LockOverlay(bool allowEmergencyUnlock)
    {
        this.allowEmergencyUnlock = allowEmergencyUnlock;

        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;

        // Tüm monitörleri kapsar
        Bounds = SystemInformation.VirtualScreen;

        BackColor = Color.Black;
        TopMost = true;
        ShowInTaskbar = false;
        Controls.Add(message);
    }

    public void SetMode(bool blackout)
    {
        message.Text = blackout ? "" : "Öğretmeninizi Dinleyiniz";
    }

    // Kilidi yalnızca ajan kapatabilir (Alt+F4 ile kapanmaz)
    public void ForceClose()
    {
        allowClose = true;
        Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!allowClose && e.CloseReason == CloseReason.UserClosing)
            e.Cancel = true;

        base.OnFormClosing(e);
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (keyData == (Keys.Alt | Keys.F4))
            return true;

        if (allowEmergencyUnlock
            && keyData == (Keys.Control | Keys.Shift | Keys.U))
        {
            EmergencyUnlock?.Invoke();
            return true;
        }

        return base.ProcessCmdKey(ref msg, keyData);
    }
}

partial class AgentForm : Form // v0.6.0: partial (dosya modülü FileModule.cs içinde)
{
    const int PowerDelaySeconds = 30;
    const string ConnectedText = "🟢 Bağlı — Ekran paylaşımı açık";

    readonly Label status = new()
    {
        Dock = DockStyle.Top,
        Height = 50,
        Text = "Bağlanıyor...",
        TextAlign = ContentAlignment.MiddleCenter
    };

    readonly TextBox messages = new()
    {
        Dock = DockStyle.Fill,
        Multiline = true,
        ReadOnly = true,
        ScrollBars = ScrollBars.Vertical
    };

    readonly CancellationTokenSource stop = new();

    readonly System.Windows.Forms.Timer lockTimer = new()
    {
        Interval = 1000
    };

    readonly System.Windows.Forms.Timer powerTimer = new()
    {
        Interval = 1000
    };

    AgentConfig config = new();
    LockOverlay? overlay;
    DateTime lockExpiresAt = DateTime.MinValue;
    DateTime powerDeadline = DateTime.MinValue;
    string powerWhat = "";

    public AgentForm()
    {
        Text = "Labora - Öğrenci Ajanı (Ekran paylaşımı açık)";
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { /* simge yüklenemezse varsayılan kalır */ }
        Width = 440;
        Height = 300;

        Controls.Add(messages);
        Controls.Add(status);

        lockTimer.Tick += (_, _) =>
        {
            if (overlay != null && DateTime.UtcNow >= lockExpiresAt)
                UnlockScreen();
        };

        powerTimer.Tick += (_, _) => UpdatePowerStatus();

        Shown += async (_, _) => await RunAsync();

        FormClosing += (_, _) =>
        {
            stop.Cancel();
            UnlockScreen();
            ShutdownClassTools(); // v0.6.1 adayı: proxy ayarını geri al
        };
    }

    // ---------- Yardımcılar ----------

    void UI(Action action)
    {
        if (!IsDisposed && IsHandleCreated)
        {
            try { BeginInvoke(action); }
            catch (InvalidOperationException) { }
        }
    }

    void Log(string text)
    {
        messages.AppendText(
            $"[{DateTime.Now:HH:mm:ss}] {text}{Environment.NewLine}"
        );
    }

    void BringToUser()
    {
        if (WindowState == FormWindowState.Minimized)
            WindowState = FormWindowState.Normal;

        TopMost = true;
        Activate();
        TopMost = false;
    }

    // ---------- Kilit ----------

    void ShowLock(bool blackout)
    {
        if (overlay == null || overlay.IsDisposed)
        {
            overlay = new LockOverlay(config.AllowEmergencyUnlock);
            overlay.EmergencyUnlock += UnlockScreen;
            overlay.FormClosed += (_, _) =>
            {
                overlay = null;
                lockTimer.Stop();
            };
        }

        overlay.SetMode(blackout);
        lockExpiresAt = DateTime.UtcNow.AddMinutes(10);

        if (!overlay.Visible)
            overlay.Show(this);

        overlay.BringToFront();
        lockTimer.Start();

        if (!powerTimer.Enabled)
            status.Text = blackout
                ? "Ekran karartıldı"
                : "Ekran kilitleme görünümü açık";
    }

    void UnlockScreen()
    {
        lockTimer.Stop();

        var o = overlay;
        overlay = null;

        if (o != null && !o.IsDisposed)
            o.ForceClose();

        if (!powerTimer.Enabled)
            status.Text = ConnectedText;
    }

    // ---------- Güç komutları ----------

    void UpdatePowerStatus()
    {
        var left = (int)Math.Ceiling(
            (powerDeadline - DateTime.UtcNow).TotalSeconds
        );

        if (left <= 0)
        {
            powerTimer.Stop();
            status.Text = $"⚠ Bilgisayar {powerWhat}...";
            return;
        }

        status.Text = $"⚠ Bilgisayar {left} sn içinde {powerWhat}";
    }

    void StartPowerCountdown(string what)
    {
        powerWhat = what;
        powerDeadline = DateTime.UtcNow.AddSeconds(PowerDelaySeconds);
        status.ForeColor = Color.DarkRed;
        powerTimer.Start();
        UpdatePowerStatus();
        BringToUser();
    }

    void StopPowerCountdown()
    {
        powerTimer.Stop();
        status.ForeColor = SystemColors.ControlText;
        status.Text = ConnectedText;
    }

    static string DescribeExitCode(int code) => code switch
    {
        1190 => "Zaten planlanmış bir kapatma/yeniden başlatma var.",
        1116 => "İptal edilecek bekleyen bir işlem yok.",
        _ => $"shutdown.exe hata kodu: {code}"
    };

    static async Task<(bool ok, string error)> RunShutdownAsync(
        string arguments)
    {
        try
        {
            using var process = Process.Start(new ProcessStartInfo
            {
                FileName = "shutdown.exe",
                Arguments = arguments,
                CreateNoWindow = true,
                UseShellExecute = false
            });

            if (process == null)
                return (false, "shutdown.exe başlatılamadı.");

            using var timeout = new CancellationTokenSource(
                TimeSpan.FromSeconds(5)
            );

            await process.WaitForExitAsync(timeout.Token);

            return process.ExitCode == 0
                ? (true, "")
                : (false, DescribeExitCode(process.ExitCode));
        }
        catch (OperationCanceledException)
        {
            return (false, "shutdown.exe zaman aşımına uğradı.");
        }
        catch (Exception ex)
        {
            return (false, ex.Message);
        }
    }

    async Task SchedulePowerAsync(bool restart)
    {
        var what = restart ? "yeniden başlatılacak" : "kapatılacak";

        // Kilit ekranı uyarıyı gizlemesin
        UnlockScreen();

        Log($"Bilgisayarın {what} komutu alındı.");

        var flag = restart ? "/r" : "/s";
        var (ok, error) = await RunShutdownAsync(
            $"{flag} /t {PowerDelaySeconds} /c \"Sinif yonetimi: ogretmen komutu\""
        );

        if (!ok)
        {
            Log("Komut uygulanamadı: " + error);
            return;
        }

        StartPowerCountdown(what);
    }

    async Task CancelPowerAsync()
    {
        var (ok, error) = await RunShutdownAsync("/a");

        if (ok)
        {
            StopPowerCountdown();
            Log("Kapatma/yeniden başlatma iptal edildi.");
        }
        else
        {
            Log("İptal edilemedi: " + error);
        }
    }

    // ---------- Bağlantı ----------

    static readonly JsonSerializerOptions ConfigJson = new() { PropertyNameCaseInsensitive = true, WriteIndented = true };

    static bool HasUsableKey(string? key) => !string.IsNullOrWhiteSpace(key)
        && !key.StartsWith("CHANGE", StringComparison.OrdinalIgnoreCase)
        && key.Length >= 20;

    // Eşleştirme denemesinin sonucu. Retry=true ise Agent kapanmaz, DelaySec sonra yeniden dener.
    readonly record struct PairOutcome(bool Paired, bool Retry, int DelaySec);

    static string ErrorCodeOf(string body)
    {
        try
        {
            using var d = JsonDocument.Parse(body);
            if (d.RootElement.ValueKind == JsonValueKind.Object
                && d.RootElement.TryGetProperty("code", out var c)
                && c.ValueKind == JsonValueKind.String)
                return c.GetString() ?? "";
        }
        catch { }
        return "";
    }

    static int RetryAfterOf(HttpResponseMessage r, int min)
    {
        var s = r.Headers.RetryAfter?.Delta?.TotalSeconds ?? 0;
        return Math.Max(min, (int)Math.Ceiling(s));
    }

    async Task<PairOutcome> PairNewDeviceAsync(string file)
    {
        if (!config.EnableAutoPairing)
        {
            UI(() => status.Text = "Eşleştirme anahtarı eksik. Otomatik eşleştirme etkin değil.");
            return new(false, false, 0);
        }
        if (string.IsNullOrWhiteSpace(config.DeviceId) || string.IsNullOrWhiteSpace(config.DisplayName))
            throw new InvalidOperationException("Cihaz adı veya kimliği eksik.");

        var wsUri = new Uri(config.ServerUrl);
        var httpScheme = wsUri.Scheme == "wss" ? "https" : "http";
        var apiRoot = new UriBuilder(wsUri) { Scheme = httpScheme, Path = "/", Query = "", Fragment = "" }.Uri;
        // Hata ayıklama için: isteğin gittiği adres (anahtar içermez).
        var target = apiRoot.Authority;
        using var http = new HttpClient { BaseAddress = apiRoot, Timeout = TimeSpan.FromSeconds(15) };

        // Anahtar Agent'ta üretilir; sunucuya yalnızca SHA-256 özeti gider.
        var key = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key))).ToLowerInvariant();
        var payload = new
        {
            protocol = 1, deviceId = config.DeviceId, displayName = config.DisplayName,
            keyHash = hash, machineName = Environment.MachineName, agentVersion = "0.5.4"
        };

        HttpResponseMessage create;
        try
        {
            create = await http.PostAsync("api/agent/pairing/requests",
                new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"), stop.Token);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !stop.IsCancellationRequested)
        {
            UI(() => { status.Text = $"Sunucuya ulaşılamıyor ({target}). 10 sn sonra tekrar denenecek."; Log($"Eşleştirme isteği gönderilemedi ({target}): {ex.Message}"); });
            return new(false, true, 10);
        }

        using (create)
        {
            if (!create.IsSuccessStatusCode)
            {
                var body = await create.Content.ReadAsStringAsync(stop.Token);
                var code = ErrorCodeOf(body);
                var http403 = (int)create.StatusCode;
                UI(() => Log($"Eşleştirme isteği → {target}: HTTP {http403} {code}"));
                switch (code)
                {
                    case "pairing_closed":
                        UI(() => status.Text = "Eşleştirme penceresi kapalı. Öğretmen panelinde pencereyi açın; Agent kendiliğinden tekrar deneyecek.");
                        return new(false, true, 5);
                    case "rate_limited":
                    case "queue_full":
                        var wait = RetryAfterOf(create, 10);
                        UI(() => status.Text = $"Sunucu şu an yoğun, {wait} sn sonra tekrar denenecek.");
                        return new(false, true, wait);
                    case "tls_required":
                        UI(() => status.Text = "Sunucu HTTPS istiyor. wss:// adresi kullanın (veya yerel test için sunucuda ALLOW_INSECURE_PAIRING=1).");
                        return new(false, false, 0);
                    case "invalid_request":
                        UI(() => status.Text = "Sunucu eşleştirme isteğini geçersiz buldu (cihaz kimliği/adı kontrol edin).");
                        return new(false, false, 0);
                    default:
                        UI(() => status.Text = $"Eşleştirme isteği reddedildi ({http403}): {body[..Math.Min(body.Length, 120)]}. 15 sn sonra tekrar denenecek.");
                        return new(false, true, 15);
                }
            }

            using var created = JsonDocument.Parse(await create.Content.ReadAsStringAsync(stop.Token));
            var id = created.RootElement.GetProperty("requestId").GetString() ?? "";
            var userCode = created.RootElement.GetProperty("userCode").GetString() ?? "";
            var deadline = DateTime.UtcNow.AddMinutes(10);
            if (created.RootElement.TryGetProperty("expiresAt", out var exp)
                && exp.ValueKind == JsonValueKind.String
                && DateTime.TryParse(exp.GetString(), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var parsed))
                deadline = parsed;
            UI(() => { status.Text = "Öğretmen onayı bekleniyor. Kod: " + userCode; Log("Eşleştirme kodu: " + userCode + " (paneldeki kodla aynı olmalı)"); });

            while (DateTime.UtcNow < deadline && !stop.IsCancellationRequested)
            {
                await Task.Delay(3000, stop.Token);
                HttpResponseMessage response;
                try { response = await http.GetAsync("api/agent/pairing/requests/" + id, stop.Token); }
                catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !stop.IsCancellationRequested) { continue; }

                using (response)
                {
                    if ((int)response.StatusCode == 404)
                    {
                        UI(() => Log("İstek sunucuda bulunamadı, yeni istek açılacak."));
                        return new(false, true, 2);
                    }
                    if (!response.IsSuccessStatusCode) continue;
                    using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(stop.Token));
                    var state = doc.RootElement.GetProperty("status").GetString();
                    if (state == "approved")
                    {
                        config.PairingKey = key;
                        // Aynı klasörde geçici dosya yaz, sonra atomik olarak değiştir.
                        var tmp = file + ".tmp";
                        await File.WriteAllTextAsync(tmp, JsonSerializer.Serialize(config, ConfigJson), stop.Token);
                        File.Move(tmp, file, true);
                        UI(() => { status.Text = "Onaylandı. Bağlanıyor..."; Log("Öğretmen eşleştirmeyi onayladı."); });
                        return new(true, false, 0);
                    }
                    if (state == "rejected")
                    {
                        UI(() => { status.Text = "Eşleştirme reddedildi. 60 sn sonra yeni istek gönderilecek."; Log("Eşleştirme reddedildi."); });
                        return new(false, true, 60);
                    }
                    if (state == "expired")
                    {
                        UI(() => Log("Eşleştirme kodunun süresi doldu, yeni kod isteniyor."));
                        return new(false, true, 2);
                    }
                }
            }
            UI(() => Log("Eşleştirme süresi doldu, yeni kod isteniyor."));
            return new(false, true, 2);
        }
    }

    async Task RunAsync()
    {
        try
        {
            var file = Path.Combine(
                AppContext.BaseDirectory,
                "agent-config.json"
            );

            config = JsonSerializer.Deserialize<AgentConfig>(
                await File.ReadAllTextAsync(file, stop.Token),
                new JsonSerializerOptions
                {
                    PropertyNameCaseInsensitive = true
                }
            ) ?? throw new Exception("Yapılandırma boş");

            if (!Uri.TryCreate(config.ServerUrl, UriKind.Absolute, out var uri)
                || uri.Scheme is not ("ws" or "wss"))
                throw new Exception("Geçersiz sunucu adresi");

            if (!HasUsableKey(config.PairingKey))
            {
                // Anahtar yoksa eşleşene kadar dene: pencere kapalıysa, sunucu kapalıysa
                // veya süre dolduysa Agent kapanmaz, bekleyip yeniden dener.
                while (true)
                {
                    var outcome = await PairNewDeviceAsync(file);
                    if (outcome.Paired) break;
                    if (!outcome.Retry) return;
                    await Task.Delay(TimeSpan.FromSeconds(outcome.DelaySec), stop.Token);
                }
            }

            if (config.CaptureIntervalMs < 1000)
                config.CaptureIntervalMs = 1000;
        }
        catch (OperationCanceledException)
        {
            return;
        }
        catch (Exception ex)
        {
            status.Text = "Yapılandırma hatası: " + ex.Message;
            return;
        }

        while (!stop.IsCancellationRequested)
        {
            try
            {
                using var ws = new ClientWebSocket();

                ws.Options.SetRequestHeader(
                    "x-agent-key",
                    config.PairingKey
                );

                await ws.ConnectAsync(
                    new Uri(config.ServerUrl),
                    stop.Token
                );

                UI(() =>
                {
                    if (!powerTimer.Enabled)
                        status.Text = ConnectedText;
                });

                await SendJson(ws, new
                {
                    type = "agent.hello",
                    deviceId = config.DeviceId,
                    name = config.DisplayName
                }, stop.Token);

                var reader = ReceiveAsync(ws, stop.Token);

                UI(StartFileService); // v0.6.0: dosya modülü (idempotent; hata ekran paylaşımını etkilemez)
                UI(StartClassTools); // v0.6.1 adayı: kısıtlama/anket/USB (idempotent)

                while (ws.State == WebSocketState.Open
                    && !stop.IsCancellationRequested
                    && !reader.IsCompleted)
                {
                    var jpg = CaptureScreen(HiQualityActive);

                    if (jpg != null)
                        await ws.SendAsync(
                            jpg,
                            WebSocketMessageType.Binary,
                            true,
                            stop.Token
                        );

                    await SendJson(ws, new
                    {
                        type = "agent.heartbeat"
                    }, stop.Token);

                    await FlushClassTools(ws, stop.Token); // v0.6.1 adayı: kuyruktaki sınıf aracı mesajları

                    await Task.Delay(
                        HiQualityActive ? 700 : config.CaptureIntervalMs,
                        stop.Token
                    );
                }

                await reader;
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                UI(() =>
                {
                    if (!powerTimer.Enabled)
                        status.Text = "🔴 Bağlantı yok: " + ex.Message;
                });
            }
            finally
            {
                UI(() => UnlockScreen());
            }

            try
            {
                await Task.Delay(3000, stop.Token);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    async Task ReceiveAsync(ClientWebSocket ws, CancellationToken ct)
    {
        var buf = new byte[8192];
        using var acc = new MemoryStream();

        while (ws.State == WebSocketState.Open
            && !ct.IsCancellationRequested)
        {
            acc.SetLength(0);
            ValueWebSocketReceiveResult r;

            // Parçalı gelen mesajları birleştir
            do
            {
                r = await ws.ReceiveAsync(buf.AsMemory(), ct);

                if (r.MessageType == WebSocketMessageType.Close)
                    return;

                acc.Write(buf, 0, r.Count);

                if (acc.Length > 64 * 1024)
                {
                    await ws.CloseAsync(
                        WebSocketCloseStatus.MessageTooBig,
                        "Mesaj çok büyük",
                        CancellationToken.None
                    );
                    return;
                }
            }
            while (!r.EndOfMessage);

            if (r.MessageType != WebSocketMessageType.Text)
                continue;

            HandleCommand(acc.ToArray());
        }
    }

    void HandleCommand(byte[] data)
    {
        try
        {
            using var doc = JsonDocument.Parse(data);
            var m = doc.RootElement;

            if (m.ValueKind != JsonValueKind.Object
                || !m.TryGetProperty("type", out var typeEl)
                || typeEl.ValueKind != JsonValueKind.String)
                return;

            switch (typeEl.GetString())
            {
                case "teacher.message":
                    if (m.TryGetProperty("text", out var txt)
                        && txt.ValueKind == JsonValueKind.String)
                    {
                        var msg = txt.GetString() ?? "";
                        UI(() => ShowTeacherMessage(msg));
                    }
                    break;

                case "teacher.lock":
                    UI(() => ShowLock(false));
                    break;

                case "teacher.blackout":
                    UI(() => ShowLock(true));
                    break;

                case "teacher.unlock":
                    UI(() => UnlockScreen());
                    break;

                case "teacher.shutdown":
                    UI(async () => await SafeAsync(
                        () => SchedulePowerAsync(restart: false)));
                    break;

                case "teacher.restart":
                    UI(async () => await SafeAsync(
                        () => SchedulePowerAsync(restart: true)));
                    break;

                case "teacher.cancelShutdown":
                    UI(async () => await SafeAsync(CancelPowerAsync));
                    break;

                // v0.6.0: dosya gönderme/toplama bildirimleri (iş FileModule.cs'te)
                case "teacher.fileAvailable":
                case "teacher.fileCancel":
                case "teacher.collectionOpen":
                case "teacher.collectionClose":
                    FileCommand(typeEl.GetString() ?? "", data);
                    break;

                // v0.6.1 adayı: öğretmen ekranı yayını ve yüksek kaliteli izleme (iş BroadcastModule.cs'te)
                case "teacher.broadcastStart":
                case "teacher.broadcastStop":
                case "teacher.watch":
                    BroadcastCommand(typeEl.GetString() ?? "", m);
                    break;

                // v0.6.1 adayı: site/uygulama kısıtlama ve anket (iş ClassToolsModule.cs'te)
                case "teacher.restrictApply":
                case "teacher.restrictClear":
                case "teacher.pollOpen":
                case "teacher.pollClose":
                case "teacher.pollVoted":
                    ClassToolsCommand(typeEl.GetString() ?? "", m);
                    break;

                // v0.7: ders kaydı / öğrenci adı (iş LessonNameModule.cs'te)
                case "teacher.nameRequest":
                case "teacher.nameAck":
                case "teacher.nameReject":
                case "teacher.nameClose":
                    LessonNameCommand(typeEl.GetString() ?? "", m);
                    break;
            }
        }
        catch (JsonException)
        {
            // Bozuk mesajı yok say, bağlantıyı düşürme
        }
        catch (Exception ex)
        {
            UI(() => Log("Komut işlenemedi: " + ex.Message));
        }
    }

    async Task SafeAsync(Func<Task> action)
    {
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            Log("Hata: " + ex.Message);
        }
    }

    void ShowTeacherMessage(string msg)
    {
        Log("Öğretmen: " + msg);

        // Kilit ekranı açıksa mesaj onun üstünde görünsün
        IWin32Window owner = overlay is { IsDisposed: false }
            ? overlay
            : this;

        MessageBox.Show(
            owner,
            msg,
            "Öğretmenden mesaj",
            MessageBoxButtons.OK,
            MessageBoxIcon.Information
        );
    }

    static async Task SendJson(
        ClientWebSocket ws,
        object data,
        CancellationToken ct)
    {
        var b = Encoding.UTF8.GetBytes(
            JsonSerializer.Serialize(data)
        );

        await ws.SendAsync(
            b,
            WebSocketMessageType.Text,
            true,
            ct
        );
    }

    static byte[]? CaptureScreen(bool hi = false)
    {
        try
        {
            var bounds = Screen.PrimaryScreen?.Bounds
                ?? Rectangle.Empty;

            if (bounds.Width == 0)
                return null;

            using var original = new Bitmap(
                bounds.Width,
                bounds.Height
            );

            using (var g = Graphics.FromImage(original))
                g.CopyFromScreen(
                    bounds.Location,
                    Point.Empty,
                    bounds.Size
                );

            // v0.6.1 adayı: öğretmen büyüttüğünde (hi) okunabilir çözünürlük; normalde önceki 480 px önizleme
            int w = hi ? Math.Min(1280, bounds.Width) : 480;
            int h = Math.Max(
                1,
                (int)(bounds.Height * ((double)w / bounds.Width))
            );

            using var resized = hi ? new Bitmap(w, h) : new Bitmap(original, new Size(w, h));
            if (hi)
                using (var g2 = Graphics.FromImage(resized))
                {
                    g2.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                    g2.DrawImage(original, 0, 0, w, h);
                }

            using var ms = new MemoryStream();

            var codec = ImageCodecInfo
                .GetImageEncoders()
                .First(x => x.MimeType == "image/jpeg");

            using var ep = new EncoderParameters(1);

            ep.Param[0] = new EncoderParameter(
                System.Drawing.Imaging.Encoder.Quality,
                hi ? 65L : 45L
            );

            resized.Save(ms, codec, ep);

            // Sunucu 400 KB üstü kareyi atar: büyük çıkarsa kaliteyi düşürüp yeniden kodla
            if (hi && ms.Length > 380_000)
            {
                ms.SetLength(0);
                using var ep2 = new EncoderParameters(1);
                ep2.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 40L);
                resized.Save(ms, codec, ep2);
            }

            return ms.ToArray();
        }
        catch
        {
            return null;
        }
    }
}
