// Labora v0.7 — Ders kaydı (öğrenci tarafı): öğretmen "İsim İste" dediğinde ad-soyad penceresi, uzun kesintiden sonra "Siz misiniz?" doğrulaması.
// Program.cs'ten yalnızca: HandleCommand içinde LessonNameCommand. Mesajlar ctOutbox kuyruğundan (ClassToolsModule.cs) gider.
// Ad sunucuda saklanır; Agent kendi başına isim tutmaz. Yönetici hakkı GEREKTİRMEZ.
using System.Drawing;
using System.Text.Json;
using System.Windows.Forms;

partial class AgentForm
{
    NameForm? nameForm;

    /// <summary>WebSocket thread'inden: değerleri hemen okur, işi UI thread'ine bırakır.</summary>
    void LessonNameCommand(string type, JsonElement m)
    {
        string? Str(string n) => m.TryGetProperty(n, out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() : null;
        var lid = Str("lessonId");
        if (string.IsNullOrEmpty(lid) || lid.Length > 64) return;
        switch (type)
        {
            case "teacher.nameRequest":
            {
                var mode = Str("mode") == "confirm" ? "confirm" : "ask";
                var name = (Str("name") ?? "").Trim(); if (name.Length > 60) name = name[..60];
                var title = (Str("title") ?? "").Trim(); if (title.Length > 80) title = title[..80];
                if (mode == "confirm" && name.Length == 0) mode = "ask";
                UI(() => NameShow(lid!, mode, name, title));
                break;
            }
            case "teacher.nameAck":
                UI(() => { if (nameForm is { IsDisposed: false } f && f.LessonId == lid) f.Dismiss(); });
                break;
            case "teacher.nameReject":
            {
                var reason = Str("reason") ?? "İsim kabul edilmedi.";
                UI(() => { if (nameForm is { IsDisposed: false } f && f.LessonId == lid) f.ShowError(reason.Length > 120 ? reason[..120] : reason); });
                break;
            }
            case "teacher.nameClose":
                UI(() => { if (nameForm is { IsDisposed: false } f && f.LessonId == lid) f.Dismiss(); });
                break;
        }
    }

    void NameShow(string lid, string mode, string name, string title)
    {
        if (nameForm is { IsDisposed: false } cur)
        {
            // Aynı ders + aynı tür istek tekrar gelirse (ör. yeniden bağlanma) yazılanı bozmadan öne getir.
            if (cur.LessonId == lid && cur.Mode == mode) { cur.BringToFront(); cur.Activate(); return; }
            cur.Dismiss();
        }
        var f = new NameForm(lid, mode, name, title);
        f.Submitted += n => ctOutbox.Enqueue(new { type = "agent.name", lessonId = lid, name = n });
        f.Confirmed += ok => ctOutbox.Enqueue(new { type = "agent.nameConfirm", lessonId = lid, ok });
        nameForm = f;
        f.Show();
        f.Activate();
    }
}

/// <summary>Ad-soyad penceresi. Cevaplanmadan kapatılamaz (Alt+F4 / X çalışmaz); öğretmen "Dersi Bitir" derse ya da sunucu onaylarsa kapanır.</summary>
sealed class NameForm : Form
{
    public string LessonId { get; }
    public string Mode { get; }
    public event Action<string>? Submitted;
    public event Action<bool>? Confirmed;
    readonly TextBox box = new() { MaxLength = 60 };
    readonly Button ok = new() { Text = "Tamam", Width = 120, Height = 34, Enabled = false };
    readonly Label err = new() { AutoSize = false, ForeColor = Color.Firebrick, Height = 22 };
    readonly System.Windows.Forms.Timer retry = new() { Interval = 15000 };
    bool allowClose;

    public NameForm(string lessonId, string mode, string name, string title)
    {
        LessonId = lessonId; Mode = mode;
        Text = "Labora - " + (mode == "confirm" ? "Doğrulama" : "Adınızı yazın");
        FormBorderStyle = FormBorderStyle.FixedDialog; ControlBox = false; MaximizeBox = false; MinimizeBox = false; ShowInTaskbar = true;
        TopMost = true; StartPosition = FormStartPosition.CenterScreen; Font = new Font("Segoe UI", 11f);
        ClientSize = new Size(470, mode == "confirm" ? 170 : 200);
        int y = 16;
        if (title.Length > 0) { Controls.Add(new Label { Text = "Ders: " + title, Left = 18, Top = y, Width = 434, Height = 22, ForeColor = Color.DimGray }); y += 28; }
        if (mode == "confirm")
        {
            Controls.Add(new Label { Text = "Bu bilgisayarda " + name + " misiniz?", Left = 18, Top = y, Width = 434, Height = 54, Font = new Font("Segoe UI", 13f, FontStyle.Bold) });
            var yes = new Button { Text = "Evet, benim", Left = 18, Top = y + 70, Width = 200, Height = 38 };
            var no = new Button { Text = "Hayır, ben değilim", Left = 232, Top = y + 70, Width = 220, Height = 38 };
            yes.Click += (_, _) => { Confirmed?.Invoke(true); Dismiss(); };
            no.Click += (_, _) => { Confirmed?.Invoke(false); Dismiss(); };
            Controls.Add(yes); Controls.Add(no); AcceptButton = yes;
        }
        else
        {
            Controls.Add(new Label { Text = "Lütfen adınızı ve soyadınızı yazın", Left = 18, Top = y, Width = 434, Height = 30, Font = new Font("Segoe UI", 12.5f, FontStyle.Bold) });
            box.Left = 18; box.Top = y + 38; box.Width = 434; box.Font = new Font("Segoe UI", 13f);
            err.Left = 18; err.Top = y + 80; err.Width = 434;
            ok.Left = 332; ok.Top = y + 106;
            Controls.Add(box); Controls.Add(err); Controls.Add(ok); AcceptButton = ok;
            box.TextChanged += (_, _) => { err.Text = ""; ok.Enabled = box.Text.Trim().Length >= 2; };
            ok.Click += (_, _) =>
            {
                var n = box.Text.Trim(); if (n.Length < 2) return;
                ok.Enabled = false; box.Enabled = false; err.ForeColor = Color.DimGray; err.Text = "Gönderiliyor…";
                retry.Stop(); retry.Start();
                Submitted?.Invoke(n);
            };
            // Yanıt gelmezse (bağlantı kopması) yeniden denenebilsin.
            retry.Tick += (_, _) => { retry.Stop(); if (IsDisposed) return; box.Enabled = true; ok.Enabled = box.Text.Trim().Length >= 2; err.ForeColor = Color.Firebrick; err.Text = "Yanıt gelmedi, tekrar deneyin."; };
            Shown += (_, _) => box.Focus();
        }
        FormClosing += (_, e) => { if (!allowClose && e.CloseReason == CloseReason.UserClosing) e.Cancel = true; retry.Stop(); };
    }

    public void ShowError(string reason)
    {
        retry.Stop(); box.Enabled = true; ok.Enabled = box.Text.Trim().Length >= 2;
        err.ForeColor = Color.Firebrick; err.Text = reason; box.Focus(); box.SelectAll();
    }

    public void Dismiss() { allowClose = true; retry.Stop(); Close(); }
}
