// Labora v0.7 — Ders kaydı: "İsim İste" çubuğu, kartlarda öğrenci adı, Geçmiş Dersler sayfası.
import React, { useCallback, useEffect, useState } from 'react';

const api = async (path, method = 'GET', body) => {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let j = null; try { j = await r.json(); } catch { /* boş */ }
  if (!r.ok) { const e = new Error(j?.error || `Hata (${r.status})`); e.status = r.status; throw e; }
  return j;
};
const T = (d) => d ? new Date(d).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const H = (d) => d ? new Date(d).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
const dur = (a, b) => { if (!a || !b) return '—'; const m = Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000)); return m >= 60 ? `${Math.floor(m / 60)} sa ${m % 60} dk` : `${m} dk`; };
const END_TR = { teacher: 'Öğretmen bitirdi', auto: 'Gece yarısı otomatik kapandı' };
const EV_TR = { ask_all: 'Herkesten isim istendi', ask_selected: 'Seçili bilgisayardan isim istendi', name_set: 'İsim girildi', name_edited: 'Öğretmen düzeltti', name_changed: 'İsim değişti', offline: 'Çevrimdışı oldu', online: 'Geri geldi', confirm_yes: 'Doğrulama: evet', confirm_no: 'Doğrulama: hayır (başka biri)' };

/** Açık ders durumu. Sunucu kapalıysa (modül yok) enabled=false olur ve arayüz hiç görünmez. */
export function useLesson(logged) {
  const [st, setSt] = useState({ enabled: false, lesson: { active: false } });
  const refresh = useCallback(async () => {
    try { setSt({ enabled: true, lesson: await api('/api/lessons/current') }); }
    catch (e) { setSt({ enabled: false, lesson: { active: false } }); }
  }, []);
  useEffect(() => { if (logged) refresh(); else setSt({ enabled: false, lesson: { active: false } }); }, [logged, refresh]);
  useEffect(() => {
    const on = (e) => setSt(s => s.enabled ? { ...s, lesson: e.detail } : s);
    window.addEventListener('labora-lesson', on); return () => window.removeEventListener('labora-lesson', on);
  }, []);
  return { ...st, refresh };
}

/** Laboratuvar sayfasında: ders adı, hedef menüsü, İsim İste, Dersi Bitir. */
export function LessonBar({ lesson, devices, selectedIds, flash }) {
  const [title, setTitle] = useState(''), [target, setTarget] = useState('all'), [busy, setBusy] = useState(false);
  const online = devices.filter(d => d.online);
  useEffect(() => { if (lesson.active) setTitle(lesson.title || ''); }, [lesson.active, lesson.id]);
  useEffect(() => { if (target !== 'all' && target !== 'selected' && !online.some(d => d.id === target)) setTarget('all'); }, [devices]);
  const named = (lesson.students || []).filter(s => s.name).length;

  async function ask() {
    if (busy) return;
    const body = {};
    if (title.trim()) body.title = title.trim();
    if (target === 'selected') { if (!selectedIds.length) { flash('Önce bilgisayar seçin (kartlardaki "Toplu işlem için seç").'); return; } body.deviceIds = selectedIds; }
    else if (target !== 'all') body.deviceIds = [target];
    setBusy(true);
    try {
      const r = await api('/api/lessons/ask-name', 'POST', body);
      flash(body.deviceIds ? `İsim istendi (${r.sent} bilgisayar).` : r.sent ? `İsim istendi (${r.sent} bilgisayar${r.skipped ? `, ${r.skipped} bilgisayarın adı zaten var` : ''}).` : `Herkesin adı var (${r.skipped}). Sonradan açılan bilgisayarlara kendiliğinden sorulur.`);
    } catch (e) { flash(e.message); }
    setBusy(false);
  }
  async function saveTitle() {
    if (!lesson.active || title.trim() === (lesson.title || '')) return;
    try { await api('/api/lessons/current', 'PUT', { title: title.trim() }); } catch (e) { flash(e.message); }
  }
  async function end() {
    if (busy || !lesson.active) return;
    if (!confirm(`Ders bitirilsin mi?\n\n${named} öğrenci adı kaydedilecek. Bitirdikten sonra isimler sıfırlanır ve yeni ders temiz başlar.`)) return;
    setBusy(true);
    try { const r = await api('/api/lessons/end', 'POST', {}); flash(`Ders kaydedildi: ${r.students.filter(s => s.name).length} öğrenci. "Geçmiş Dersler" sayfasından görebilirsiniz.`); }
    catch (e) { flash(e.message); }
    setBusy(false);
  }

  return <div className="bulk-toolbar lesson-bar">
    <span>
      <b>Ders</b>{' — '}
      {lesson.active ? <>açık · {T(lesson.startedAt)} · <b>{named}</b>/{(lesson.students || []).length || 0} isim</> : 'henüz başlamadı (İsim İste ile başlar)'}
    </span>
    <div className="bulk-actions">
      <input className="lesson-title" value={title} maxLength={80} placeholder="Ders adı (isteğe bağlı)" onChange={e => setTitle(e.target.value)} onBlur={saveTitle} />
      <select className="lesson-target" value={target} onChange={e => setTarget(e.target.value)} aria-label="İsim istenecek bilgisayar">
        <option value="all">Tüm bilgisayarlar</option>
        <option value="selected">Seçili bilgisayarlar ({selectedIds.length})</option>
        {online.length > 0 && <optgroup label="Tek bilgisayar">{online.map(d => <option key={d.id} value={d.id}>{d.display_name}</option>)}</optgroup>}
      </select>
      <button className="bulk-send" disabled={busy} onClick={ask}>👤 İsim İste</button>
      <button className="outline" disabled={busy || !lesson.active} onClick={end}>■ Dersi Bitir</button>
    </div>
  </div>;
}

/** Kart üstünde öğrenci adı (ders açıkken). */
export function StudentTag({ lesson, deviceId, online, flash }) {
  if (!lesson.active || !online) return null;
  const s = (lesson.students || []).find(x => x.deviceId === deviceId);
  async function edit() {
    const v = prompt('Öğrenci adı (boş bırakırsanız silinir):', s?.name || '');
    if (v === null) return;
    try { await api(`/api/lessons/current/students/${encodeURIComponent(deviceId)}`, 'PUT', { name: v }); } catch (e) { flash(e.message); }
  }
  return <div className={`stu-tag ${s?.name ? '' : 'stu-none'}`}>
    <span title={s?.name || 'İsim girilmedi'}>👤 {s?.name || 'İsim girilmedi'}</span>
    {s?.duplicate && <i className="stu-dup" title="Aynı isim başka bir bilgisayarda da var">⚠</i>}
    <button className="stu-edit" onClick={edit} title="İsmi düzelt" aria-label="İsmi düzelt">✎</button>
  </div>;
}

/** Geçmiş Dersler sayfası. */
export function LessonHistory({ flash }) {
  const [list, setList] = useState(null), [archived, setArchived] = useState(false), [sel, setSel] = useState(null), [detail, setDetail] = useState(null), [err, setErr] = useState('');
  const load = useCallback(async () => {
    try { setList((await api('/api/lessons' + (archived ? '?archived=1' : ''))).lessons); setErr(''); } catch (e) { setErr(e.message); }
  }, [archived]);
  useEffect(() => { load(); const on = () => load(); window.addEventListener('labora-lesson-ended', on); return () => window.removeEventListener('labora-lesson-ended', on); }, [load]);
  useEffect(() => {
    if (!sel) { setDetail(null); return; }
    api(`/api/lessons/${encodeURIComponent(sel)}`).then(setDetail).catch(e => { flash(e.message); setSel(null); });
  }, [sel]);
  async function del(l) {
    if (!confirm(`"${l.title || 'Adsız ders'}" (${T(l.startedAt)}) kaydı KALICI olarak silinsin mi?\n\nİsimler ve olaylar geri getirilemez. İsterseniz önce CSV olarak indirin.`)) return;
    try { await api(`/api/lessons/${encodeURIComponent(l.id)}`, 'DELETE'); if (sel === l.id) setSel(null); flash('Ders kaydı silindi.'); load(); } catch (e) { flash(e.message); }
  }
  if (err) return <main className="main"><div className="empty">{err}</div></main>;
  return <main className="main">
    <div className="section-head"><div><h2>Geçmiş Dersler</h2><p>Biten derslerin kaydı bu bilgisayarda saklanır. Öğrenci adı, katılma saati ve çevrimdışı olma anları CSV olarak indirilebilir.</p></div><div className="lesson-actions"><label className="cl-ack" style={{ margin: 0 }}><input type="checkbox" checked={archived} onChange={e => { setSel(null); setArchived(e.target.checked); }} /> Arşivdekileri göster</label><button className="outline" onClick={load}>↻ Yenile</button></div></div>
    {list === null ? <div className="empty">Yükleniyor…</div> : list.length === 0 ? <div className="empty">{archived ? 'Arşivde ders yok.' : 'Henüz biten ders yok.'}</div> :
      <table className="lesson-table"><thead><tr><th>Başlangıç</th><th>Ders</th><th>Süre</th><th>İsimli / Toplam</th><th>Bitiş</th><th></th></tr></thead><tbody>
        {list.map(l => <tr key={l.id} className={sel === l.id ? 'on' : ''}>
          <td>{T(l.startedAt)}</td><td>{l.title || <i>Adsız ders</i>}</td><td>{dur(l.startedAt, l.endedAt)}</td><td>{l.named} / {l.total}</td><td>{END_TR[l.endReason] || l.endReason}</td>
          <td className="lesson-actions"><button className="outline" onClick={() => setSel(sel === l.id ? null : l.id)}>{sel === l.id ? 'Kapat' : 'Ayrıntı'}</button>
            <a className="outline" href={`/api/lessons/${encodeURIComponent(l.id)}/csv`} download>⬇ CSV</a>
            <button className="outline danger" onClick={() => del(l)}>🗑 Sil</button></td></tr>)}
      </tbody></table>}
    {detail && <section className="lesson-detail">
      <h3>{detail.lesson.title || 'Adsız ders'} <small>{T(detail.lesson.startedAt)} → {T(detail.lesson.endedAt)} · {dur(detail.lesson.startedAt, detail.lesson.endedAt)}</small></h3>
      <div className="lesson-actions"><a className="outline" href={`/api/lessons/${encodeURIComponent(detail.lesson.id)}/csv`} download>⬇ Öğrenciler (CSV)</a><a className="outline" href={`/api/lessons/${encodeURIComponent(detail.lesson.id)}/csv?kind=events`} download>⬇ Olaylar (CSV)</a></div>
      <table className="lesson-table"><thead><tr><th>Bilgisayar</th><th>Öğrenci</th><th>Katılma</th><th>Çevrimdışı olma</th></tr></thead><tbody>
        {detail.students.map(s => <tr key={s.deviceId}><td>{s.deviceName}</td><td>{s.name || <i>isim girilmedi</i>}</td><td>{H(s.joinedAt)}</td><td>{s.offlineCount} kez</td></tr>)}
      </tbody></table>
      <h4>Olaylar</h4>
      {detail.events.length === 0 ? <p className="hint">Olay yok.</p> : <ul className="lesson-events">{detail.events.map(e => <li key={e.id}><b>{H(e.at)}</b> {e.deviceName ? <>· {e.deviceName} · </> : ' · '}{EV_TR[e.type] || e.type}{e.type === 'name_changed' || e.type === 'name_edited' ? ` (${e.detail?.from || '—'} → ${e.detail?.to || '—'})` : e.detail?.name ? ` (${e.detail.name})` : e.detail?.gapSec != null ? ` (${Math.round(e.detail.gapSec / 60 * 10) / 10} dk sonra)` : ''}</li>)}</ul>}
    </section>}
  </main>;
}
