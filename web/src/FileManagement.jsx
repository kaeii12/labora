import React, { useEffect, useRef, useState } from 'react';
import {
  filesConfig, listTransfers, createTransfer, cancelTransfer, retryTransfer, listCollections, archiveCollection, createCollection, closeCollection,
  zipUrl, submissionUrl, uploadFile, STATUS_TR, fmtSize, extOf,
} from './filesApi.js';

const fmtTime = (iso) => { try { return new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
const remaining = (iso) => { const s = Math.max(0, Math.round((new Date(iso) - Date.now()) / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)} sa ${Math.floor((s % 3600) / 60)} dk` : s >= 60 ? `${Math.floor(s / 60)} dk` : `${s} sn`; };

function usePoll(fn, ms, enabled = true) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const tick = () => { if (alive) ref.current(); };
    tick();
    const t = setInterval(tick, ms);
    return () => { alive = false; clearInterval(t); };
  }, [ms, enabled]);
}

/** Hedef cihaz seçici: mevcut laboratuvar seçimini başlangıç olarak alır. */
function TargetPicker({ devices, value, onChange }) {
  const online = devices.filter(d => d.online).map(d => d.id);
  const toggle = (id) => onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id]);
  return <div className="fm-targets">
    <div className="fm-targets-bar">
      <b>{value.length}</b> bilgisayar seçildi
      <span className="fm-spacer" />
      <button type="button" className="sm" disabled={!online.length} onClick={() => onChange(online)}>Tüm bağlıları seç</button>
      <button type="button" className="sm" disabled={!value.length} onClick={() => onChange([])}>Temizle</button>
    </div>
    <div className="fm-device-list">
      {devices.length === 0 && <div className="hint">Kayıtlı cihaz yok. Önce Cihaz Yönetimi bölümünden bilgisayar ekleyin.</div>}
      {devices.map(d => <label key={d.id} className={`fm-device ${value.includes(d.id) ? 'on' : ''}`}>
        <input type="checkbox" checked={value.includes(d.id)} onChange={() => toggle(d.id)} />
        <span>{d.display_name}</span>
        <span className={d.online ? 'status online-status' : 'status'}><i />{d.online ? 'Bağlı' : 'Çevrimdışı'}</span>
      </label>)}
    </div>
    {value.some(id => !devices.find(d => d.id === id)?.online) && <div className="hint">Çevrimdışı bilgisayarlar bağlandığında dosyayı kendiliğinden alır (süre sınırı içinde).</div>}
  </div>;
}

function SendTab({ cfg, devices, preselected, flash }) {
  const [file, setFile] = useState(null);
  const [targets, setTargets] = useState(preselected);
  const [upload, setUpload] = useState(null);       // { name, loaded, total }
  const [transfers, setTransfers] = useState([]);
  const abortRef = useRef(null);
  const fileInput = useRef(null);

  const refresh = async () => { const r = await listTransfers(); if (r.ok) setTransfers(r.data.transfers || []); };
  usePoll(refresh, 2000);

  const problem = !file ? '' : file.size === 0 ? 'Dosya boş' : file.size > cfg.maxBytes ? `Dosya en fazla ${fmtSize(cfg.maxBytes)} olabilir` : !cfg.allowedExtensions.includes(extOf(file.name)) ? `".${extOf(file.name)}" uzantısına izin verilmiyor` : '';

  async function send(e) {
    e.preventDefault();
    if (!file || problem || !targets.length || upload) return;
    const c = await createTransfer({ fileName: file.name, size: file.size, mime: file.type || '', deviceIds: targets });
    if (!c.ok) { flash(c.data.error || 'Aktarım başlatılamadı'); return; }
    setUpload({ name: file.name, loaded: 0, total: file.size, id: c.data.transferId });
    const up = uploadFile(c.data.uploadPath, file, (loaded, total) => setUpload(u => u && { ...u, loaded, total }));
    abortRef.current = up;
    const r = await up.done;
    abortRef.current = null; setUpload(null);
    if (r.ok) { flash('Dosya sunucuya yüklendi, bilgisayarlara iletiliyor'); setFile(null); if (fileInput.current) fileInput.current.value = ''; }
    else if (r.aborted) { await cancelTransfer(c.data.transferId); flash('Yükleme iptal edildi'); }
    else flash(r.data.error || 'Yükleme başarısız');
    refresh();
  }
  async function act(fn, id, dev, okMsg) { const r = await fn(id, dev); flash(r.ok ? okMsg : (r.data.error || 'İşlem başarısız')); refresh(); }

  return <>
    <form className="fm-card" onSubmit={send}>
      <h3>1. Dosya seçin</h3>
      <input ref={fileInput} type="file" className="fm-file" accept={cfg.allowedExtensions.map(x => '.' + x).join(',')} onChange={e => setFile(e.target.files?.[0] || null)} disabled={!!upload} />
      {file && <div className="fm-fileinfo"><b>{file.name}</b> · {fmtSize(file.size)}</div>}
      {problem && <div className="fm-error">{problem}</div>}
      <div className="hint">En fazla {fmtSize(cfg.maxBytes)}. Dosyalar öğrenci bilgisayarında asla otomatik çalıştırılmaz; <code>.exe</code>, <code>.bat</code>, <code>.js</code> gibi türler kabul edilmez.</div>
      <h3>2. Hedef bilgisayarlar</h3>
      <TargetPicker devices={devices} value={targets} onChange={setTargets} />
      <div className="fm-actions">
        <button className="bulk-send" disabled={!file || !!problem || !targets.length || !!upload}>{upload ? 'Yükleniyor…' : `📤 ${targets.length || ''} bilgisayara gönder`}</button>
        {upload && <button type="button" className="sm danger" onClick={() => abortRef.current?.abort()}>Yüklemeyi iptal et</button>}
      </div>
      {upload && <div className="fm-progress"><div style={{ width: `${Math.round(upload.loaded / upload.total * 100)}%` }} /><span>{upload.name}: {fmtSize(upload.loaded)} / {fmtSize(upload.total)} (%{Math.round(upload.loaded / upload.total * 100)})</span></div>}
    </form>

    <div className="section-head"><div><h2>Aktarım durumu</h2><p>Her bilgisayar için ayrı durum. “Tamamlandı”, yalnızca öğrenci Agent'ı dosyayı kaydedip SHA-256 ile doğruladığında görünür.</p></div></div>
    {transfers.length === 0 && <div className="empty">Henüz dosya gönderilmedi.</div>}
    {transfers.map(t => <div key={t.id} className="fm-card fm-transfer">
      <div className="fm-transfer-head">
        <div><b>{t.fileName}</b> <span className="fm-muted">· {fmtSize(t.size)} · {fmtTime(t.createdAt)}</span>
          {t.status === 'uploading' && <span className="badge pending">Sunucuya yükleniyor</span>}
          {t.status === 'expired' && <span className="badge blocked">Süresi doldu</span>}
          {t.status === 'failed' && <span className="badge blocked">Başarısız{t.error ? `: ${t.error}` : ''}</span>}
        </div>
        {t.targets.some(x => ['queued', 'sending', 'offline'].includes(x.status)) && <button className="sm danger" onClick={() => act(cancelTransfer, t.id, undefined, 'Aktarım iptal edildi')}>Tümünü iptal et</button>}
        {t.status === 'ready' && t.targets.filter(x => ['failed', 'cancelled', 'offline'].includes(x.status)).length > 1 && <button className="sm" onClick={() => act(retryTransfer, t.id, undefined, 'Yeniden denenecek')}>Başarısızları tekrar dene</button>}
      </div>
      <table className="dm-table fm-table"><tbody>
        {t.targets.map(x => {
          const pct = t.size ? Math.min(100, Math.round(x.received / t.size * 100)) : 0;
          return <tr key={x.deviceId}>
            <td className="fm-dev">{devices.find(d => d.id === x.deviceId)?.display_name || x.deviceId}</td>
            <td><span className={`badge fm-${x.status}`}>{STATUS_TR[x.status] || x.status}</span></td>
            <td className="fm-bar">{['sending', 'completed'].includes(x.status) && <><div className="fm-progress sm"><div style={{ width: `${x.status === 'completed' ? 100 : pct}%` }} /></div><small>{fmtSize(x.status === 'completed' ? t.size : x.received)} / {fmtSize(t.size)}</small></>}
              {x.error && <small className="fm-errtext">{x.error}</small>}{x.status === 'completed' && x.savedAs && <small className="fm-muted"> · kaydedildi: {x.savedAs}</small>}</td>
            <td className="dm-actions">
              {['queued', 'sending', 'offline'].includes(x.status) && <button className="sm danger" onClick={() => act(cancelTransfer, t.id, x.deviceId, 'İptal edildi')}>İptal</button>}
              {t.status === 'ready' && ['failed', 'cancelled', 'offline'].includes(x.status) && <button className="sm" onClick={() => act(retryTransfer, t.id, x.deviceId, 'Yeniden denenecek')}>Tekrar dene</button>}
            </td>
          </tr>;
        })}
      </tbody></table>
    </div>)}
  </>;
}

function CollectTab({ devices, preselected, flash }) {
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [targets, setTargets] = useState(preselected);
  const [sessions, setSessions] = useState([]);
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const refresh = async () => { const r = await listCollections(showArchived); if (r.ok) setSessions(r.data.sessions || []); };
  usePoll(refresh, 3000);

  async function start(e) {
    e.preventDefault();
    if (busy || !title.trim() || !targets.length) return;
    setBusy(true);
    try {
      const r = await createCollection({ title: title.trim(), note: note.trim(), minutes: Number(minutes) || 60, deviceIds: targets });
      if (r.ok) { flash(`Toplama başlatıldı: ${r.data.notified} bilgisayara bildirildi${r.data.offline ? `, ${r.data.offline} çevrimdışı (bağlanınca görecek)` : ''}`); setTitle(''); setNote(''); }
      else flash(r.data.error || 'Toplama başlatılamadı');
    } finally { setBusy(false); refresh(); }
  }
  async function archive(s, on) {
    if (on && !confirm(`“${s.title}” listeden kaldırılsın mı?\n\nDosyalar ve teslimler SİLİNMEZ; “Arşivlenenleri göster” bölümünden geri getirebilir ve ZIP indirebilirsiniz.`)) return;
    const r = await archiveCollection(s.id, on); flash(r.ok ? (on ? 'Oturum arşivlendi' : 'Oturum arşivden çıkarıldı') : (r.data?.error || 'İşlem başarısız')); refresh();
  }
  async function close(s) { if (!confirm(`“${s.title}” toplama oturumu kapatılsın mı?\n\nÖğrenciler artık dosya gönderemez. Toplanan dosyalar silinmez.`)) return; const r = await closeCollection(s.id); flash(r.ok ? 'Oturum kapatıldı' : (r.data.error || 'Kapatılamadı')); refresh(); }

  return <>
    <form className="fm-card" onSubmit={start}>
      <h3>Yeni toplama oturumu</h3>
      <div className="fm-row">
        <label>Oturum adı<input value={title} maxLength={100} onChange={e => setTitle(e.target.value)} placeholder="Python Hesap Makinesi Ödevi" /></label>
        <label>Süre (dakika)<input type="number" min="1" max="1440" value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
      </div>
      <label className="fm-wide">Öğrencilere gösterilecek not (isteğe bağlı)<input value={note} maxLength={300} onChange={e => setNote(e.target.value)} placeholder="hesap_makinesi.py dosyanızı seçip gönderin" /></label>
      <div className="hint">Öğrenciler dosyalarını <b>kendileri seçerek</b> teslim eder. Öğretmen öğrencinin bilgisayarındaki dosyalara erişemez.</div>
      <TargetPicker devices={devices} value={targets} onChange={setTargets} />
      <div className="fm-actions"><button className="bulk-send" disabled={busy || !title.trim() || !targets.length}>{busy ? 'Başlatılıyor…' : '📥 Toplamayı başlat'}</button></div>
    </form>

    <div className="section-head"><div><h2>Toplama oturumları</h2><p>{showArchived ? 'Arşivlenen oturumlar. Dosyalar diskte durur, ZIP indirebilirsiniz.' : 'Teslim durumunu izleyin, dosyaları indirin. Eski teslimler hiçbir zaman silinmez; kapalı oturumları arşivleyerek listeden kaldırabilirsiniz.'}</p></div><button className="sm" onClick={() => { setSessions([]); setShowArchived(v => !v); }}>{showArchived ? '← Güncel oturumlar' : '🗄 Arşivlenenleri göster'}</button></div>
    {sessions.length === 0 && <div className="empty">{showArchived ? 'Arşivlenmiş oturum yok.' : 'Henüz toplama oturumu yok.'}</div>}
    {sessions.map(s => {
      const done = s.targets.filter(t => t.submitted).length;
      return <div key={s.id} className="fm-card fm-transfer">
        <div className="fm-transfer-head">
          <div><b>{s.title}</b> <span className={`badge ${s.status === 'open' ? 'approved' : 'blocked'}`}>{s.status === 'open' ? `Açık · ${remaining(s.expiresAt)} kaldı` : 'Kapalı'}</span>
            <div className="fm-muted">{done} / {s.targets.length} teslim · {s.submissions.length} dosya · klasör: <code>ToplananDosyalar/{s.folder}</code></div></div>
          <div className="fm-actions">
            {s.submissions.length > 0 && <a className="sm go fm-link" href={zipUrl(s.id)}>⬇ ZIP indir</a>}
            {s.status === 'open' && <button className="sm danger" onClick={() => close(s)}>Oturumu kapat</button>}
            {s.status !== 'open' && !s.archived && <button className="sm" onClick={() => archive(s, true)}>Arşivle</button>}
            {s.archived && <button className="sm" onClick={() => archive(s, false)}>Arşivden çıkar</button>}
          </div>
        </div>
        <table className="dm-table fm-table"><tbody>
          {s.targets.map(t => {
            const mine = s.submissions.filter(x => x.deviceId === t.deviceId);
            return <tr key={t.deviceId}>
              <td className="fm-dev">{devices.find(d => d.id === t.deviceId)?.display_name || t.deviceId}</td>
              <td><span className={`badge ${t.submitted ? 'approved' : 'pending'}`}>{t.submitted ? `Teslim edildi (${t.submissionCount})` : (t.online ? 'Bekleniyor' : 'Çevrimdışı')}</span></td>
              <td>{mine.map(x => <div key={x.id} className="fm-sub"><a href={submissionUrl(x.id)}>{x.storedAs}</a> <small className="fm-muted">{fmtSize(x.size)} · {fmtTime(x.createdAt)}</small></div>)}</td>
            </tr>;
          })}
        </tbody></table>
      </div>;
    })}
  </>;
}

export default function FileManagement({ flash, devices, preselected = [] }) {
  const [cfg, setCfg] = useState(null);        // null = yükleniyor, false = modül kapalı
  const [tab, setTab] = useState('send');
  useEffect(() => { let on = true; filesConfig().then(r => { if (on) setCfg(r.ok ? r.data : false); }); return () => { on = false; }; }, []);
  const known = (devices || []).map(d => ({ id: d.id, display_name: d.display_name, online: !!d.online }));

  return <main className="main fm">
    <div className="section-head"><div><h2>Dosya Yönetimi</h2><p>Öğrenci bilgisayarlarına dosya gönderin veya öğrencilerin hazırladığı dosyaları toplayın.</p></div>
      {cfg && <div className="filters"><button className={tab === 'send' ? 'active' : ''} onClick={() => setTab('send')}>Dosya Gönder</button><button className={tab === 'collect' ? 'active' : ''} onClick={() => setTab('collect')}>Dosya Topla</button></div>}</div>
    {cfg === null && <div className="empty">Yükleniyor…</div>}
    {cfg === false && <div className="dm-banner"><b>Dosya modülü sunucuda kapalı.</b> Sunucu <code>.env</code> dosyasına <code>FILES_ENABLED=1</code> ekleyip veritabanı geçişini (<code>node scripts/migrate-0600.mjs</code>) uyguladıktan sonra sunucuyu yeniden başlatın. Ayrıntılar README_v0.6.0.md içindedir.</div>}
    {cfg && tab === 'send' && <SendTab cfg={cfg} devices={known} preselected={preselected} flash={flash} />}
    {cfg && tab === 'collect' && <CollectTab devices={known} preselected={preselected} flash={flash} />}
  </main>;
}
