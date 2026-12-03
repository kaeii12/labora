import React, { useEffect, useRef, useState } from 'react';
import { getBroadcastState, subscribeBroadcast, startBroadcast, stopBroadcast } from './broadcastController.js';

const STATE_TR = { watching: 'İzliyor', notConnected: 'Bağlanıyor…', closedByStudent: 'Öğrenci kapattı', offline: 'Çevrimdışı' };

function useBroadcast() {
  const [s, setS] = useState(getBroadcastState());
  useEffect(() => subscribeBroadcast(setS), []);
  return s;
}

/** Üst çubukta her sayfada görünen yayın göstergesi ve durdurma düğmesi. */
export function BroadcastPill() {
  const s = useBroadcast();
  useEffect(() => { const t = document.title.replace(/^● YAYINDA — /, ''); document.title = s.phase === 'live' ? '● YAYINDA — ' + t : t; }, [s.phase]);
  if (s.phase !== 'live' && s.phase !== 'starting') return null;
  return <div className="bc-pill"><i />{s.phase === 'live' ? 'EKRANINIZ YAYINDA' : 'Yayın başlıyor…'}<button className="sm danger" onClick={stopBroadcast}>Yayını durdur</button></div>;
}

export default function BroadcastPanel({ devices, preselected, flash }) {
  const s = useBroadcast();
  const [cfg, setCfg] = useState(null);           // null: yükleniyor, false: modül kapalı
  const [mode, setMode] = useState('all');
  const [picked, setPicked] = useState(preselected || []);
  const [ack, setAck] = useState(false);
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => { fetch('/api/broadcast/config').then(async r => { if (alive.current) setCfg(r.ok ? await r.json() : false); }).catch(() => alive.current && setCfg(false)); }, []);
  useEffect(() => {
    if (!cfg) return undefined;
    const tick = () => fetch('/api/broadcast/status').then(r => r.json()).then(j => { if (alive.current) setStatus(j); }).catch(() => {});
    tick(); const t = setInterval(tick, 2000); return () => clearInterval(t);
  }, [cfg, s.phase]);
  useEffect(() => { if (s.error) flash?.(s.error); }, [s.error]);

  const online = devices.filter(d => d.online);
  const names = Object.fromEntries(devices.map(d => [d.id, d.display_name]));
  const toggle = (id) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);
  const live = s.phase === 'live' || s.phase === 'starting';
  const orphan = !live && status?.active;       // sayfa yenilendi: sunucuda eski oturum kalmış
  const canStart = ack && !live && !orphan && (mode === 'all' ? online.length > 0 : picked.length > 0);

  if (cfg === null) return <main className="main"><div className="fm-card">Yükleniyor…</div></main>;
  if (cfg === false) return <main className="main"><div className="fm-card"><h3>Ekran yayını kapalı</h3><p className="fm-muted">Bu özellik varsayılan olarak kapalıdır. Sunucu <code>.env</code> dosyasına <code>BROADCAST_ENABLED=1</code> ekleyip sunucuyu yeniden başlatın.</p></div></main>;

  return <main className="main">
    <div className="fm-card">
      <h3>Ekranımı Yayınla</h3>
      <p className="fm-muted">Seçtiğiniz pencere/ekran öğrencilerin Agent'ında <b>salt okunur</b> bir pencerede görünür. Öğrenciler sizin bilgisayarınızı kontrol edemez. Yayın kaydedilmez.</p>
      {!window.isSecureContext && <div className="fm-error">Bu adres güvenli bağlam değil; tarayıcı ekran yakalamayı engeller. Paneli <b>http://localhost:3001</b> ile açın.</div>}
      {s.fallback && live && <div className="fm-error">Bu tarayıcıda hızlı yakalama yolu yok; yayın sekme arka plandayken yavaşlayabilir. Chrome veya Edge önerilir.</div>}
      <div className="fm-row">
        <label>Yayın başlığı (isteğe bağlı)<input value={title} maxLength={80} disabled={live} onChange={e => setTitle(e.target.value)} placeholder="Örn. Python — Döngüler" /></label>
      </div>
      <div className="bc-modes">
        <label><input type="radio" checked={mode === 'all'} disabled={live} onChange={() => setMode('all')} /> Tüm bağlı öğrenciler <small>({online.length} bağlı; sonradan bağlananlar da katılır)</small></label>
        <label><input type="radio" checked={mode === 'selected'} disabled={live} onChange={() => setMode('selected')} /> Seçili öğrenciler <small>({picked.length})</small></label>
      </div>
      {mode === 'selected' && <div className="fm-device-list">
        {devices.map(d => <label key={d.id} className={`fm-device ${picked.includes(d.id) ? 'on' : ''}`}>
          <input type="checkbox" disabled={live} checked={picked.includes(d.id)} onChange={() => toggle(d.id)} /><span>{d.display_name}</span>
          <span className={d.online ? 'status online-status' : 'status'}><i />{d.online ? 'Bağlı' : 'Çevrimdışı'}</span>
        </label>)}
      </div>}
      {!live && <label className="bc-ack"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /> Ekranımda görünen bildirimlerin ve kişisel bilgilerin öğrencilere görüneceğini anlıyorum.</label>}
      <div className="fm-actions">
        {!live && <button className="primary" disabled={!canStart} onClick={() => startBroadcast({ mode, deviceIds: mode === 'selected' ? picked : undefined, title })}>▶ Yayını Başlat</button>}
        {live && <button className="danger" onClick={stopBroadcast}>■ Yayını Durdur</button>}
        {orphan && <button className="danger" onClick={async () => { await fetch('/api/broadcast/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); setStatus({ active: false }); }}>Sunucudaki eski yayını sonlandır</button>}
        {live && <span className="fm-muted">Gönderilen kare: {s.sent} · ≈{s.kbps} kbit/sn</span>}
      </div>
    </div>
    {status?.active && <div className="fm-card">
      <h3>Yayın durumu</h3>
      <div className="fm-targets-bar"><b>{status.watching}</b> izliyor · {status.targetCount} hedef · {status.state === 'live' ? 'kaynak bağlı' : 'kaynak bekleniyor'}</div>
      <table className="fm-table"><tbody>
        {status.devices.map(d => <tr key={d.deviceId}><td className="fm-dev">{names[d.deviceId] || d.deviceId}</td><td>{STATE_TR[d.state] || d.state}</td></tr>)}
        {status.devices.length === 0 && <tr><td className="fm-muted">Hedef cihaz yok.</td></tr>}
      </tbody></table>
    </div>}
  </main>;
}
