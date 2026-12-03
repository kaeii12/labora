// Labora v0.7 — "Geçmişi temizle": arşivle / geri getir / kalıcı sil (açık ve devam eden kayıtlara dokunulmaz).
import React, { useCallback, useEffect, useState } from 'react';

const api = async (path, body) => {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
  let j = null; try { j = await r.json(); } catch { /* boş */ }
  if (!r.ok) throw new Error(j?.error || `Hata (${r.status})`);
  return j;
};
const LABEL = { transfers: 'Gönderilen dosyalar', collections: 'Toplanan ödevler (dosyalarıyla)', polls: 'Anketler', usb: 'USB olayları', lessons: 'Geçmiş dersler (isim kayıtları)' };
const ORDER = ['transfers', 'collections', 'polls', 'usb', 'lessons'];
const mb = (b) => b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`;

export default function Cleanup({ flash }) {
  const [open, setOpen] = useState(false);
  const [scopes, setScopes] = useState({ transfers: true, collections: true, polls: true, usb: true, lessons: false });
  const [older, setOlder] = useState('all'), [counts, setCounts] = useState(null), [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('pick'), [ack, setAck] = useState(false);
  const chosen = ORDER.filter(s => scopes[s] && counts?.[s]?.available);
  const body = { scopes: chosen, olderThan: older };

  const refresh = useCallback(async () => {
    try { setCounts((await api('/api/housekeeping/preview', { scopes: ORDER, olderThan: older })).counts); } catch (e) { flash(e.message); }
  }, [older]);
  useEffect(() => { if (open) { setStage('pick'); setAck(false); refresh(); } }, [open, older]);

  const sum = (k) => chosen.reduce((a, s) => a + (counts?.[s]?.[k] || 0), 0);
  async function run(action) {
    if (busy || !chosen.length) return;
    setBusy(true);
    try {
      const r = await api('/api/housekeeping/' + action, action === 'delete' ? { ...body, confirm: true } : body);
      const n = Object.values(r.done).reduce((a, b) => a + b, 0);
      flash(action === 'archive' ? `${n} kayıt arşivlendi (listelerden kalktı; "Arşivden geri getir" ile döner).` : action === 'restore' ? `${n} kayıt arşivden geri getirildi.` : `${n} kayıt ve dosyaları kalıcı olarak silindi.`);
      setStage('pick'); setAck(false); await refresh();
    } catch (e) { flash(e.message); }
    setBusy(false);
  }

  return <>
    <button className="outline" onClick={() => setOpen(true)} title="Eski kayıtları arşivle veya sil">🧹 Geçmişi temizle</button>
    {open && <div className="overlay" onClick={() => !busy && setOpen(false)}><div className="modal cleanup" onClick={e => e.stopPropagation()}>
      <div className="modal-head"><h2>Geçmişi temizle</h2><button className="outline" disabled={busy} onClick={() => setOpen(false)}>Kapat ✕</button></div>
      <p className="hint">Açık anket, açık ders, süren toplama ve gönderilmekte olan dosyalar <b>asla</b> etkilenmez.</p>
      <div className="cl-rows">{ORDER.filter(s => counts?.[s]?.available).map(s => { const c = counts[s]; return <label key={s} className="cl-row">
        <input type="checkbox" checked={!!scopes[s]} disabled={busy || stage === 'confirm'} onChange={e => setScopes({ ...scopes, [s]: e.target.checked })} />
        <span><b>{LABEL[s]}</b><small>{c.deletable} kayıt{c.bytes ? ` · ${mb(c.bytes)}` : ''}{c.archived ? ` · ${c.archived} arşivde` : ''}{c.protected ? ` · ${c.protected} devam ediyor (korunur)` : ''}</small></span></label>; })}
        {!counts && <p className="hint">Yükleniyor…</p>}</div>
      <label className="cl-date">Hangi kayıtlar: <select value={older} disabled={busy || stage === 'confirm'} onChange={e => setOlder(e.target.value)}>
        <option value="all">Tümü</option><option value="30d">30 günden eski</option><option value="today">Bugünden önceki</option></select></label>
      {stage === 'pick' && <>
        <p className="cl-sum">Arşivlenecek: <b>{sum('archivable')}</b> · Arşivde: <b>{sum('archived')}</b> · Silinebilecek: <b>{sum('deletable')}</b></p>
        <div className="cl-actions">
          <button className="bulk-send" disabled={busy || !sum('archivable')} onClick={() => run('archive')}>🗂 Arşivle ({sum('archivable')})</button>
          <button className="outline" disabled={busy || !sum('archived')} onClick={() => run('restore')}>↩ Arşivden geri getir ({sum('archived')})</button>
          <button className="outline danger" disabled={busy || !sum('deletable')} onClick={() => { setStage('confirm'); setAck(false); }}>🗑 Kalıcı sil…</button>
        </div>
        <p className="hint">Önerilen: önce <b>Arşivle</b>. Arşivlenen kayıtlar listelerden kalkar ama silinmez; dilediğinizde geri getirebilirsiniz.</p></>}
      {stage === 'confirm' && <div className="cl-danger">
        <b>Kalıcı silinecek: {sum('deletable')} kayıt{chosen.some(s => counts[s].bytes) ? ` ve ${mb(chosen.reduce((a, s) => a + counts[s].bytes, 0))} dosya` : ''}.</b>
        <ul>{chosen.filter(s => counts[s].deletable).map(s => <li key={s}>{LABEL[s]}: {counts[s].deletable}</li>)}</ul>
        <p>Bu işlem <b>geri alınamaz</b>; toplanan öğrenci ödev dosyaları diskten de silinir.</p>
        <label className="cl-ack"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /> Geri alınamayacağını anlıyorum</label>
        <div className="cl-actions"><button className="outline danger" disabled={busy || !ack} onClick={() => run('delete')}>Evet, kalıcı sil</button><button className="outline" disabled={busy} onClick={() => setStage('pick')}>Vazgeç</button></div></div>}
    </div></div>}
  </>;
}
