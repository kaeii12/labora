// Labora v0.6.0 — Agent dosya modülü: arayüz tarafı (AgentForm'un parçası).
// Mevcut ekran paylaşımı / kilit / mesaj / güç kodlarına dokunmaz; Program.cs'ten yalnızca iki yerden çağrılır:
//   StartFileService()  -> sunucuya bağlanıp hello gönderildikten sonra
//   FileCommand(...)    -> WebSocket'ten gelen teacher.file* / teacher.collection* komutları
using System.Text;
using System.Text.Json;
using System.Windows.Forms;
using System.Drawing;

partial class AgentForm
{
    FileService? fileService;
    Button? submitButton;
    CollectionDialog? collectionDialog;
    readonly HashSet<string> announcedSessions = new();
    bool collectionsInitialized;

    sealed class FileHost : IFileHost
    {
        readonly AgentForm f;
        public FileHost(AgentForm f) { this.f = f; }
        public void Log(string text) => f.UI(() => f.Log(text));
        public void Notice(string title, string text) => f.UI(() => FileToast.ShowToast(title, text));
        public void CollectionsChanged(IReadOnlyList<CollectionInfo> open) => f.UI(() => f.OnCollectionsChanged(open));
    }

    string IncomingDir()
    {
        var c = config.IncomingFolder;
        if (!string.IsNullOrWhiteSpace(c) && Path.IsPathRooted(c)) return Path.GetFullPath(c);
        // Varsayılan: C:\Users\<Kullanıcı>\Documents\Labora\GelenDosyalar
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "Labora", "GelenDosyalar");
    }

    /// <summary>Dosya hizmetini bir kez başlatır (idempotent). Hata olursa ekran paylaşımını etkilemez.</summary>
    void StartFileService()
    {
        if (fileService != null) return;
        try
        {
            var wsUri = new Uri(config.ServerUrl);
            var root = new UriBuilder(wsUri) { Scheme = wsUri.Scheme == "wss" ? "https" : "http", Path = "/", Query = "", Fragment = "" }.Uri;
            fileService = new FileService(new FileHost(this), FileService.CreateHttp(), root, config.DeviceId, () => config.PairingKey, IncomingDir);
            var svc = fileService;
            _ = Task.Run(async () =>
            {
                try { await svc.RunAsync(stop.Token); }
                catch (Exception ex) { UI(() => Log("Dosya modülü durdu: " + ex.Message)); }
            });
            Log("Dosya modülü hazır. Gelen dosyalar: " + IncomingDir());
        }
        catch (Exception ex)
        {
            fileService = null;
            Log("Dosya modülü başlatılamadı: " + ex.Message);
        }
    }

    /// <summary>WebSocket thread'inden çağrılır; yalnızca hizmeti uyandırır veya iptal eder.</summary>
    void FileCommand(string type, byte[] data)
    {
        var svc = fileService;
        if (svc == null) return;
        try
        {
            if (type == "teacher.fileCancel")
            {
                using var doc = JsonDocument.Parse(data);
                if (doc.RootElement.TryGetProperty("transferId", out var id) && id.ValueKind == JsonValueKind.String)
                    svc.Cancel(id.GetString() ?? "");
            }
            else svc.Wake();
        }
        catch (JsonException) { }
    }

    void OnCollectionsChanged(IReadOnlyList<CollectionInfo> open)
    {
        EnsureSubmitButton();
        if (submitButton != null)
        {
            submitButton.Visible = open.Count > 0;
            submitButton.Text = open.Count > 0 ? $"📤 Öğretmene dosya teslim et ({open.Count})" : "";
        }
        collectionDialog?.SetCollections(open);
        // First server snapshot contains pre-existing sessions, not new requests.
        if (!collectionsInitialized)
        {
            collectionsInitialized = true;
            foreach (var c in open) announcedSessions.Add(c.SessionId);
            return;
        }
        announcedSessions.IntersectWith(open.Select(c => c.SessionId));
        foreach (var c in open)
        {
            if (!announcedSessions.Add(c.SessionId)) continue;
            Log($"Öğretmen dosya istiyor: {c.Title}" + (string.IsNullOrWhiteSpace(c.Note) ? "" : " — " + c.Note));
            FileToast.ShowToast("Öğretmen dosya istiyor", c.Title);
            BringToUser();
            // Teslim penceresi sadece ogrencinin butona basmasiyla acilir.
            // Yeniden baglantida eski oturumlar otomatik pencere acmaz.
            break; // aynı anda tek bildirim
        }
    }

    void EnsureSubmitButton()
    {
        if (submitButton != null) return;
        submitButton = new Button { Text = "", Dock = DockStyle.Bottom, Height = 42, Visible = false };
        submitButton.Click += (_, _) => ShowCollectionDialog();
        Controls.Add(submitButton);
    }

    void ShowCollectionDialog()
    {
        var svc = fileService;
        if (svc == null || svc.Collections.Count == 0) return;
        if (collectionDialog != null && !collectionDialog.IsDisposed) { collectionDialog.Activate(); return; }
        collectionDialog = new CollectionDialog(svc, svc.Collections, msg => Log(msg));
        collectionDialog.FormClosed += (_, _) => collectionDialog = null;
        collectionDialog.Show(this);
    }
}

/// <summary>Öğrencinin teslim edeceği dosyayı KENDİSİNİN seçtiği pencere. Hiçbir klasör taranmaz.</summary>
sealed class CollectionDialog : Form
{
    readonly FileService svc;
    readonly Action<string> log;
    readonly ComboBox list = new() { Left = 12, Top = 38, Width = 440, DropDownStyle = ComboBoxStyle.DropDownList };
    readonly Label note = new() { Left = 12, Top = 70, Width = 440, Height = 40 };
    readonly Label info = new() { Left = 12, Top = 112, Width = 440, Height = 34 };
    readonly Button pick = new() { Text = "Dosya seç ve gönder…", Left = 12, Top = 150, Width = 200, Height = 32 };
    readonly Button close = new() { Text = "Kapat", Left = 352, Top = 150, Width = 100, Height = 32 };
    readonly ProgressBar bar = new() { Left = 12, Top = 192, Width = 440, Height = 18, Maximum = 100 };
    readonly Label result = new() { Left = 12, Top = 216, Width = 440, Height = 40 };
    List<CollectionInfo> items = new();
    readonly CancellationTokenSource cts = new();
    bool busy;

    public CollectionDialog(FileService svc, IReadOnlyList<CollectionInfo> open, Action<string> log)
    {
        this.svc = svc; this.log = log;
        Text = "Öğretmene dosya teslim et";
        Width = 480; Height = 310;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false; MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        TopMost = true;
        var head = new Label { Text = "Öğretmeniniz dosya istiyor. Göndereceğiniz dosyayı SİZ seçersiniz; başka hiçbir dosyaya erişilmez.", Left = 12, Top = 8, Width = 440, Height = 26 };
        Controls.Add(head); Controls.Add(list); Controls.Add(note); Controls.Add(info); Controls.Add(pick); Controls.Add(close); Controls.Add(bar); Controls.Add(result);
        list.SelectedIndexChanged += (_, _) => Refresh2();
        pick.Click += async (_, _) => await PickAndSendAsync();
        close.Click += (_, _) => Close();
        FormClosing += (_, _) => { if (!busy) cts.Cancel(); };
        SetCollections(open);
    }

    public void SetCollections(IReadOnlyList<CollectionInfo> open)
    {
        items = open.ToList();
        var keep = list.SelectedIndex;
        list.Items.Clear();
        foreach (var c in items) list.Items.Add(c.Title);
        if (items.Count > 0) list.SelectedIndex = Math.Clamp(keep, 0, items.Count - 1);
        Refresh2();
    }

    CollectionInfo? Current => list.SelectedIndex >= 0 && list.SelectedIndex < items.Count ? items[list.SelectedIndex] : null;

    void Refresh2()
    {
        var c = Current;
        pick.Enabled = c != null && !busy;
        note.Text = c?.Note ?? "";
        info.Text = c == null ? "Açık toplama oturumu yok." : $"En fazla {Math.Max(1, c.MaxBytes / 1048576)} MB. Süre sonu: {c.ExpiresAtUtc.ToLocalTime():HH:mm}";
    }

    // Windows kabuk/dosya seçici uzantıları bazen ShowDialog sırasında takılabilir.
    // Seçiciyi ayrı bir STA iş parçacığında açarak Agent'ın UI thread'ini serbest tut.
    static Task<string?> ChooseFileAsync(CollectionInfo c)
    {
        var completion = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() =>
        {
            try
            {
                using var dlg = new OpenFileDialog
                {
                    Title = $"“{c.Title}” için gönderilecek dosyayı seçin",
                    CheckFileExists = true,
                    Multiselect = false,
                    AutoUpgradeEnabled = false
                };
                if (c.AllowedExtensions.Length > 0)
                    dlg.Filter = "İzin verilen dosyalar|" + string.Join(";", c.AllowedExtensions.Select(e => "*." + e.TrimStart('.'))) + "|Tüm dosyalar|*.*";
                completion.TrySetResult(dlg.ShowDialog() == DialogResult.OK ? dlg.FileName : null);
            }
            catch (Exception ex) { completion.TrySetException(ex); }
        }) { IsBackground = true, Name = "Labora-FilePicker" };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        return completion.Task;
    }

    async Task PickAndSendAsync()
    {
        var c = Current;
        if (c == null || busy) return;
        busy = true;
        Refresh2();
        pick.Text = "Dosya seçici açılıyor…";
        // TopMost, dosya seçicinin arkada kalmasına neden olabilir.
        var wasTopMost = TopMost;
        TopMost = false;
        try
        {
            string? path;
            try { path = await ChooseFileAsync(c); }
            catch (Exception ex)
            {
                result.Text = "Dosya seçici açılamadı: " + ex.Message;
                result.ForeColor = Color.Firebrick;
                return;
            }
            if (IsDisposed || string.IsNullOrWhiteSpace(path)) return;
            var size = new FileInfo(path).Length;
            var ask = MessageBox.Show(this, $"Şu dosya öğretmene gönderilecek:\n\n{Path.GetFileName(path)}  ({size / 1024.0:0.#} KB)\n\nOnaylıyor musunuz?", "Dosya teslimi", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (ask != DialogResult.Yes) return;

            bar.Value = 0;
            result.Text = "Gönderiliyor…";
            var r = await svc.SubmitAsync(c, path, (sent, total) =>
            {
                if (!IsDisposed && IsHandleCreated)
                    BeginInvoke(new Action(() => bar.Value = (int)Math.Min(100, total == 0 ? 0 : sent * 100 / total)));
            }, cts.Token);
            if (IsDisposed) return;
            result.Text = (r.Ok ? "✔ " : "✖ ") + r.Message + (r.SavedAs != null ? $" ({r.SavedAs})" : "");
            result.ForeColor = r.Ok ? Color.SeaGreen : Color.Firebrick;
            log((r.Ok ? "Teslim edildi: " : "Teslim başarısız: ") + r.Message + " — " + Path.GetFileName(path));
            if (r.Ok) bar.Value = 100;
        }
        catch (Exception ex)
        {
            if (!IsDisposed) { result.Text = "İşlem hatası: " + ex.Message; result.ForeColor = Color.Firebrick; }
        }
        finally
        {
            if (!IsDisposed) { TopMost = wasTopMost; busy = false; pick.Text = "Dosya seç ve gönder…"; Refresh2(); }
        }
    }

}

/// <summary>Odağı çalmayan, birkaç saniye sonra kendiliğinden kapanan küçük bildirim.</summary>
sealed class FileToast : Form
{
    static FileToast? current;
    readonly System.Windows.Forms.Timer timer = new() { Interval = 7000 };
    protected override bool ShowWithoutActivation => true;

    FileToast(string title, string text)
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        TopMost = true; ShowInTaskbar = false;
        Width = 360; Height = 84;
        BackColor = Color.FromArgb(29, 53, 84);
        var wa = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1024, 768);
        Location = new Point(wa.Right - Width - 16, wa.Bottom - Height - 16);
        Controls.Add(new Label { Text = title, ForeColor = Color.White, Font = new Font("Segoe UI", 10, FontStyle.Bold), Left = 12, Top = 8, Width = 336, Height = 22 });
        Controls.Add(new Label { Text = text, ForeColor = Color.White, Font = new Font("Segoe UI", 9), Left = 12, Top = 32, Width = 336, Height = 44 });
        timer.Tick += (_, _) => Close();
        FormClosed += (_, _) => { timer.Dispose(); if (current == this) current = null; };
        timer.Start();
    }

    public static void ShowToast(string title, string text)
    {
        try { current?.Close(); current = new FileToast(title, text); current.Show(); }
        catch { /* bildirim başarısız olsa da aktarım etkilenmez */ }
    }
}