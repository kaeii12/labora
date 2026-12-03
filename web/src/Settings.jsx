// Labora v0.7 — Ayarlar: öğretmen şifresini değiştir, genel eşleştirme anahtarını yenile.
import React, { useEffect, useState } from 'react';

const api = async (path, method = 'GET', body) => {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let j = null; try { j = await r.json(); } catch { /* boş */ }
  if (!r.ok) throw new Error(j?.error || `Hata (${r.status})`);
  return j;
};

export default function Settings({ flash }) {
  const [info, setInfo] = useState(null), [cur, setCur] = useState(''), [nw, setNw] = useState(''), [nw2, setNw2] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [kcur, setKcur] = useState(''), [key, setKey] = useState(''), [kerr, setKerr] = useState('');
  const load = () => api('/api/settings').then(setInfo).catch(e => flash(e.message));
  useEffect(() => { load(); }, []);
  const min = info?.passwordMin || 8;

  async function changePw(e) {
    e.preventDefault(); setErr('');
    if (nw.length < min) return setErr(`Yeni şifre en az ${min} karakter olmalı.`);
    if (nw !== nw2) return setErr('Yeni şifre ve tekrarı aynı değil.');
    setBusy(true);
    try { const r = await api('/api/settings/password', 'POST', { current: cur, next: nw }); setCur(''); setNw(''); setNw2(''); flash(`Şifre değiştirildi.${r.closedSessions ? ` ${r.closedSessions} başka oturum kapatıldı.` : ''}`); load(); }
    catch (e2) { setErr(e2.message); }
    setBusy(false);
  }
  async function rotate(e) {
    e.preventDefault(); setKerr('');
    const warn = info.pairingEnforced
      ? 'Genel eşleştirme anahtarı yenilensin mi?\n\nBu sunucuda bilgisayarlar kendi anahtarlarıyla bağlanıyor; mevcut bilgisayarlar etkilenmez.'
      : 'Eşleştirme anahtarı yenilensin mi?\n\nBu sunucuda bilgisayarlar BU anahtarla bağlanıyor. Yenileyince her öğrenci bilgisayarındaki agent-config.json içindeki PairingKey değerini yeni anahtarla değiştirmeniz gerekir; aksi halde yeniden bağlanamazlar (şu an bağlı olanlar bağlantı koptuğunda).';
    if (!confirm(warn)) return;
    setBusy(true);
    try { const r = await api('/api/settings/pairing-key/rotate', 'POST', { current: kcur }); setKey(r.key); setKcur(''); load(); }
    catch (e2) { setKerr(e2.message); }
    setBusy(false);
  }
  async function copy() { try { await navigator.clipboard.writeText(key); flash('Anahtar panoya kopyalandı.'); } catch { flash('Kopyalanamadı; anahtarı elle seçip kopyalayın.'); } }

  return <main className="main settings">
    <section className="st-card">
      <h2>Öğretmen şifresi</h2>
      <p className="hint">Şifre sunucuda özetlenerek saklanır; <code>.env</code> dosyasını düzenlemeniz gerekmez. {info && (info.passwordSource === 'panel' ? 'Şu an panelden belirlenen şifre geçerli.' : 'Şu an .env dosyasındaki şifre geçerli.')}</p>
      <form onSubmit={changePw} className="st-form">
        <label>Mevcut şifre<input type="password" value={cur} onChange={e => setCur(e.target.value)} autoComplete="current-password" required /></label>
        <label>Yeni şifre (en az {min} karakter)<input type="password" value={nw} onChange={e => setNw(e.target.value)} autoComplete="new-password" required /></label>
        <label>Yeni şifre (tekrar)<input type="password" value={nw2} onChange={e => setNw2(e.target.value)} autoComplete="new-password" required /></label>
        {err && <div className="st-err" role="alert">{err}</div>}
        <button className="bulk-send" disabled={busy}>Şifreyi değiştir</button>
      </form>
      <p className="hint">Şifre değişince bu oturum açık kalır, diğer öğretmen oturumları kapanır. Şifreyi unutursanız sunucu klasöründe <code>node --env-file=.env scripts\reset-teacher-password.mjs</code> komutu .env şifresini yeniden geçerli yapar.</p>
    </section>
    <section className="st-card">
      <h2>Eşleştirme anahtarı</h2>
      {info?.pairingEnforced
        ? <p className="hint st-note">Bu sunucuda her bilgisayar <b>kendi anahtarıyla</b> bağlanıyor ve öğretmen onayı gerekiyor. Genel anahtar bağlantıda kullanılmıyor; yenilemek mevcut bilgisayarları <b>etkilemez</b>. Tek bir bilgisayarın anahtarını <b>Cihaz Yönetimi</b> sayfasından yenileyebilirsiniz.</p>
        : <p className="hint st-note st-warn">Bu sunucuda tüm bilgisayarlar <b>bu genel anahtarla</b> bağlanıyor. Yenilerseniz her öğrenci bilgisayarında <code>agent-config.json</code> içindeki <b>PairingKey</b> değerini yeni anahtarla değiştirmeniz gerekir.</p>}
      <form onSubmit={rotate} className="st-form">
        <label>Şifreniz (onay için)<input type="password" value={kcur} onChange={e => setKcur(e.target.value)} autoComplete="current-password" required /></label>
        {kerr && <div className="st-err" role="alert">{kerr}</div>}
        <button className="outline danger" disabled={busy}>Anahtarı yenile</button>
      </form>
      {key && <div className="st-key"><b>Yeni anahtar (bir daha gösterilmez):</b><div className="st-keyrow"><input readOnly value={key} onFocus={e => e.target.select()} /><button className="outline" onClick={copy}>Kopyala</button><button className="outline" onClick={() => setKey('')}>Gizle</button></div>
        <small>Bu anahtarı sohbet veya e-postaya yapıştırmayın; yalnızca ilgili bilgisayarın agent-config.json dosyasına yazın.</small></div>}
    </section>
  </main>;
}
