import React, { useEffect, useRef, useState } from 'react';
import { PAIRING_REQUESTS_ENABLED, listRequests, approveRequest, rejectRequest, setWindow } from './pairingApi.js';

const STEPS = [
  ['1', 'Öğrenci bilgisayarında Agent kurulur', 'Sunucu adresi ve bilgisayar adı girilir; ekranda 6 karakterlik bir kod görünür.'],
  ['2', 'İstek burada görünür', 'Yeni cihaz bildirimi ve doğrulama kodu bu bölümde listelenir.'],
  ['3', 'Kodu karşılaştırıp onaylayın', 'Koddaki harfler öğrenci ekranıyla aynıysa Onayla\'ya basın; tanımıyorsanız Reddet.'],
  ['4', 'Bilgisayar kendi anahtarıyla bağlanır', 'Anahtar öğrenci bilgisayarında üretilir; burada hiçbir zaman gösterilmez.']
];

function leftText(expiresAt, now) {
  const s = Math.max(0, Math.round((new Date(expiresAt).getTime() - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function Steps() {
  return <ol className="pr-steps">{STEPS.map(([n, t, d]) =>
    <li key={n}><span className="pr-num">{n}</span><div><b>{t}</b><p>{d}</p></div></li>)}</ol>;
}

export default function PairingRequests({ flash, onChanged }) {
  // Özellik kapalıyken: hiçbir istek yok, çalışıyormuş gibi gösterilmez.
  if (!PAIRING_REQUESTS_ENABLED) {
    return <section className="pr-card pr-off">
      <div className="pr-head"><h3>Otomatik eşleştirme</h3><span className="badge pending">Hazırlık aşamasında</span></div>
      <p className="pr-lead">Bu özellik sunucu tarafı tamamlanınca etkinleşecek. Şu an yeni bilgisayar eklemek için aşağıdaki
        <b> "Yeni cihaz ekle ve anahtar üret"</b> yöntemi kullanılır.</p>
      <Steps />
    </section>;
  }
  return <PairingLive flash={flash} onChanged={onChanged} />;
}

function PairingLive({ flash, onChanged }) {
  const [state, setState] = useState({ loaded: false, unsupported: false, error: '', requests: [], window: null });
  const [names, setNames] = useState({});
  const [replace, setReplace] = useState({});
  const [busy, setBusy] = useState('');
  const [now, setNow] = useState(Date.now());
  const seen = useRef(null);

  async function load() {
    const r = await listRequests();
    if (r.ok) {
      const requests = Array.isArray(r.data.requests) ? r.data.requests : [];
      const ids = new Set(requests.filter(x => x.status === 'pending').map(x => x.requestId));
      if (seen.current) {
        const fresh = requests.filter(x => x.status === 'pending' && !seen.current.has(x.requestId));
        if (fresh.length) flash(`Yeni eşleştirme isteği: ${fresh.map(x => x.displayName).join(', ')}`);
      }
      seen.current = ids;
      setState({ loaded: true, unsupported: false, error: '', requests, window: r.data.window ?? null });
    } else if (r.status === 404 || r.status === 501) {
      setState(s => ({ ...s, loaded: true, unsupported: true, error: '' }));
    } else if (r.status === 401) {
      setState(s => ({ ...s, loaded: true, error: r.message }));
    } else {
      setState(s => ({ ...s, loaded: true, error: r.message }));
    }
  }
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, []);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  async function act(id, fn, okMsg) {
    if (busy) return;
    setBusy(id);
    try {
      const r = await fn();
      flash(r.ok ? okMsg : r.message);
      if (r.ok && onChanged) onChanged();
    } finally { setBusy(''); load(); }
  }
  const approve = q => act(q.requestId, () => approveRequest(q.requestId, {
    displayName: (names[q.requestId] ?? q.displayName).trim() || q.displayName,
    replaceExisting: !!replace[q.requestId]
  }), `${q.displayName} onaylandı. Bilgisayar birkaç saniye içinde bağlanır.`);
  const reject = q => {
    if (!confirm(`${q.displayName} (${q.userCode}) isteği reddedilsin mi?`)) return;
    return act(q.requestId, () => rejectRequest(q.requestId), `${q.displayName} isteği reddedildi`);
  };
  const toggleWindow = open => act('window', () => setWindow(open, 10), open ? 'Eşleştirme 10 dakika açık' : 'Eşleştirme kapatıldı');

  const pending = state.requests.filter(r => r.status === 'pending' && new Date(r.expiresAt).getTime() > now);
  const recent = state.requests.filter(r => r.status !== 'pending').slice(0, 5);

  return <section className="pr-card">
    <div className="pr-head">
      <h3>Bekleyen eşleştirme istekleri {pending.length > 0 && <span className="pr-count">{pending.length}</span>}</h3>
      {state.window && <div className="pr-window">
        <span className={`badge ${state.window.open ? 'approved' : 'blocked'}`}>{state.window.open ? 'Eşleştirme açık' : 'Eşleştirme kapalı'}</span>
        <button className="sm" disabled={!!busy} onClick={() => toggleWindow(!state.window.open)}>{state.window.open ? 'Kapat' : '10 dk aç'}</button>
      </div>}
    </div>
    {state.error && <div className="dm-banner">⚠ {state.error}</div>}
    {state.unsupported && <div className="dm-banner">⚠ <b>Sunucu eşleştirme isteklerini henüz desteklemiyor.</b> Sunucu geliştiricisi PAIRING_API_CONTRACT.md'deki uç noktaları ekleyene kadar bu bölüm boş kalır. Mevcut yöntemler etkilenmez.</div>}
    {!state.unsupported && state.loaded && pending.length === 0 && <div className="empty">Bekleyen istek yok. Öğrenci bilgisayarında Agent kurulumu başlatıldığında burada görünür.</div>}
    <div className="pr-list">
      {pending.map(q => <div className="pr-item" key={q.requestId}>
        <div className="pr-code" title="Öğrenci ekranındaki kodla aynı olmalı">{q.userCode}</div>
        <div className="pr-body">
          <label>Cihaz adı
            <input value={names[q.requestId] ?? q.displayName} maxLength={100}
              onChange={e => setNames(n => ({ ...n, [q.requestId]: e.target.value }))} />
          </label>
          <div className="dm-id">Kimlik: {q.deviceId}{q.machineName ? ` · ${q.machineName}` : ''}{q.ip ? ` · ${q.ip}` : ''} · kalan {leftText(q.expiresAt, now)}</div>
          {q.existingDevice && <div className="pr-warn">⚠ Bu kimlikle kayıtlı bir cihaz zaten var
            ({q.existingDeviceStatus === 'blocked' ? 'engelli' : q.existingDeviceStatus === 'approved' ? 'onaylı' : 'onay bekliyor'}).
            Yalnızca aynı bilgisayarı yeniden eşleştiriyorsanız devam edin.
            {q.existingDeviceStatus !== 'blocked' && <label className="pr-check"><input type="checkbox" checked={!!replace[q.requestId]}
              onChange={e => setReplace(r => ({ ...r, [q.requestId]: e.target.checked }))} /> Mevcut cihazın yerine geç (eski anahtar geçersiz olur)</label>}
          </div>}
        </div>
        <div className="dm-actions">
          <button className="sm go" disabled={!!busy || (q.existingDevice && (q.existingDeviceStatus === 'blocked' || !replace[q.requestId]))} onClick={() => approve(q)}>Onayla</button>
          <button className="sm danger" disabled={!!busy} onClick={() => reject(q)}>Reddet</button>
        </div>
      </div>)}
    </div>
    {recent.length > 0 && <div className="pr-recent"><b>Son sonuçlar:</b> {recent.map(r =>
      <span key={r.requestId} className={`badge ${r.status === 'rejected' || r.status === 'expired' ? 'blocked' : 'approved'}`}>
        {r.displayName} · {{ approved: 'onaylandı', completed: 'tamamlandı', rejected: 'reddedildi', expired: 'süresi doldu' }[r.status] || r.status}</span>)}</div>}
    <details className="pr-how"><summary>Eşleştirme nasıl çalışır?</summary><Steps /></details>
  </section>;
}
