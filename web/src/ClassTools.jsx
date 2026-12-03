// Labora v0.6.1 adayı — Sınıf Araçları: site/uygulama kısıtlama, rastgele seçim, anket, USB uyarıları.
import React, { useCallback, useEffect, useRef, useState } from 'react';

const api = async (path, method = 'GET', body) => {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let j = null; try { j = await r.json(); } catch { /* boş */ }
  if (!r.ok) throw new Error(j?.error || `Hata (${r.status})`);
  return j;
};
const STATE_TR = { applied: 'Uygulandı', pending: 'Bekliyor…', failed: 'Uygulanamadı', offline: 'Çevrimdışı' };
const DETAIL_TR = { 'upstream-proxy': 'bilgisayarda başka bir proxy ayarı var', registry: 'kayıt defterine erişilemedi', error: 'beklenmeyen hata' };
/** PNG/JPG dosyasını en fazla 1280 px genişliğe küçültüp JPEG'e çevirir (≈1 MB altı); {data(base64), url} döndürür. */
async function prepareImage(file) {
  if (!/^image\/(png|jpeg)$/.test(file.type)) throw new Error('Yalnızca PNG veya JPG görsel eklenebilir.');
  if (file.size > 15 * 1024 * 1024) throw new Error('Görsel çok büyük (en fazla 15 MB).');
  const bmp = await createImageBitmap(file);
  const sc = Math.min(1, 1280 / bmp.width), w = Math.max(1, Math.round(bmp.width * sc)), h = Math.max(1, Math.round(bmp.height * sc));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h); cx.drawImage(bmp, 0, 0, w, h); bmp.close?.();
  let q = 0.88, blob;
  do { blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', q)); q -= 0.12; } while (blob.size > 900_000 && q > 0.3);
  if (blob.size > 900_000) throw new Error('Görsel küçültülemedi; daha küçük bir görsel deneyin.');
  const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
  return { data, url: URL.createObjectURL(blob), kb: Math.round(blob.size / 1024) };
}
const fmtT = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Her sayfada: USB takıldı uyarıları (sunucudan anlık gelir). */
export function UsbToaster() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const on = (e) => {
      const m = e.detail; const id = Math.random();
      setItems(p => [...p.slice(-3), { ...m, id }]);
      setTimeout(() => setItems(p => p.filter(x => x.id !== id)), 12000);
    };
    window.addEventListener('labora-usb', on); return () => window.removeEventListener('labora-usb', on);
  }, []);
  if (!items.length) return null;
  return <div className="ct-usb-stack">{items.map(i => <div key={i.id} className={`ct-usb ${i.action}`}>
    <b>{i.name}</b> — USB {i.action === 'inserted' ? 'takıldı' : 'çıkarıldı'} ({i.drive}{i.label ? ` · ${i.label}` : ''}{i.sizeMb ? ` · ${Math.round(i.sizeMb / 1024)} GB` : ''})
    <button className="sm" onClick={() => setItems(p => p.filter(x => x.id !== i.id))}>Kapat</button></div>)}</div>;
}

function Targets({ devices, mode, setMode, picked, setPicked, disabled }) {
  const online = devices.filter(d => d.online);
  const toggle = (id) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);
  return <>
    <div className="bc-modes">
      <label><input type="radio" checked={mode === 'all'} disabled={disabled} onChange={() => setMode('all')} /> Tüm bağlı bilgisayarlar <small>({online.length} bağlı; sonradan bağlananlar da dahil)</small></label>
      <label><input type="radio" checked={mode === 'selected'} disabled={disabled} onChange={() => setMode('selected')} /> Seçili bilgisayarlar <small>({picked.length})</small></label>
    </div>
    {mode === 'selected' && <div className="fm-device-list">{devices.map(d => <label key={d.id} className={`fm-device ${picked.includes(d.id) ? 'on' : ''}`}>
      <input type="checkbox" disabled={disabled} checked={picked.includes(d.id)} onChange={() => toggle(d.id)} /><span>{d.display_name}</span>
      <span className={d.online ? 'status online-status' : 'status'}><i />{d.online ? 'Bağlı' : 'Çevrimdışı'}</span></label>)}</div>}
  </>;
}

function RestrictTab({ devices, preselected, flash }) {
  const [rules, setRules] = useState([]); const [listDate, setListDate] = useState('');
  const [status, setStatus] = useState({ active: false }); const [profiles, setProfiles] = useState([]);
  const [kind, setKind] = useState('site'); const [val, setVal] = useState('');
  const [mode, setMode] = useState('all'); const [picked, setPicked] = useState(preselected || []);
  const [minutes, setMinutes] = useState(60); const [pname, setPname] = useState(''); const [busy, setBusy] = useState(false);
  const alive = useRef(true); useEffect(() => () => { alive.current = false; }, []);
  const err = (e) => flash?.(e.message);
  const loadRules = useCallback(() => api('/api/restrict/rules').then(j => { if (alive.current) { setRules(j.rules); setListDate(j.builtinListDate); } }).catch(err), []);
  const loadProfiles = useCallback(() => api('/api/restrict/profiles').then(j => alive.current && setProfiles(j.profiles)).catch(() => {}), []);
  useEffect(() => { loadRules(); loadProfiles(); }, []);
  useEffect(() => { const t = () => api('/api/restrict/status').then(j => alive.current && setStatus(j)).catch(() => {}); t(); const i = setInterval(t, 2000); return () => clearInterval(i); }, []);
  const names = Object.fromEntries(devices.map(d => [d.id, d.display_name]));
  const act = async (fn, ok) => { setBusy(true); try { await fn(); if (ok) flash?.(ok); } catch (e) { err(e); } finally { alive.current && setBusy(false); } };
  const add = () => act(async () => { await api('/api/restrict/rules', 'POST', { kind, value: val }); setVal(''); await loadRules(); });
  const sites = rules.filter(r => r.kind === 'site'), apps = rules.filter(r => r.kind === 'app');
  const activeCount = rules.filter(r => r.active).length;
  const target = { mode, deviceIds: mode === 'selected' ? picked : undefined, minutes: Number(minutes) };
  const canStart = !status.active && activeCount > 0 && (mode === 'all' || picked.length > 0);
  const row = (r) => <tr key={r.id} className={r.active ? '' : 'ct-off'}>
    <td><label><input type="checkbox" checked={r.active} onChange={e => act(async () => { await api(`/api/restrict/rules/${r.id}/active`, 'POST', { active: e.target.checked }); await loadRules(); })} /> {r.value}</label></td>
    <td className="fm-muted">{r.source === 'builtin' ? 'hazır liste' : 'sizin'}</td>
    <td>{r.source === 'custom' && <button className="sm danger" onClick={() => act(async () => { await api(`/api/restrict/rules/${r.id}`, 'DELETE'); await loadRules(); })}>Sil</button>}</td></tr>;

  return <>
    {status.active && <div className="fm-card ct-active">
      <h3>🔒 Kısıtlama AKTİF — kalan {fmtT(status.remainingSec)}</h3>
      <div className="fm-targets-bar">{status.siteCount} site · {status.appCount} uygulama · {status.mode === 'all' ? 'tüm sınıf' : 'seçili bilgisayarlar'}</div>
      <table className="fm-table"><tbody>{status.devices.map(d => <tr key={d.deviceId}>
        <td className="fm-dev">{names[d.deviceId] || d.name}</td>
        <td><span className={`badge ${d.state === 'applied' ? 'approved' : d.state === 'failed' ? 'blocked' : 'pending'}`}>{STATE_TR[d.state] || d.state}</span> {d.detail && <small className="fm-muted">{DETAIL_TR[d.detail] || d.detail}</small>}</td>
        <td>{d.blockedTotal > 0 ? <>🚫 {d.blockedTotal} engelleme <small className="fm-muted">{d.top.map(t => `${t.domain} (${t.count})`).join(', ')}</small></> : <small className="fm-muted">engelleme yok</small>}</td></tr>)}
        {!status.devices.length && <tr><td className="fm-muted">Henüz bağlı bilgisayar yok.</td></tr>}</tbody></table>
      <div className="fm-actions"><button className="danger" disabled={busy} onClick={() => act(async () => { await api('/api/restrict/stop', 'POST', {}); }, 'Kısıtlamalar kaldırıldı.')}>🔓 Kısıtlamaları kaldır (serbest bırak)</button></div>
    </div>}
    <div className="fm-card">
      <h3>Engelli site ve uygulama listesi</h3>
      <p className="fm-muted">Kutusu işaretli satırlar engellenir. Site adının tamamı yazılır (örn. <code>chatgpt.com</code>); alt adresleri de engellenir. Hazır yapay zekâ listesi {listDate} tarihlidir, eksiksiz değildir — eksik gördüğünüz siteyi aşağıdan ekleyin.</p>
      <div className="fm-row ct-add">
        <select value={kind} onChange={e => setKind(e.target.value)}><option value="site">Site</option><option value="app">Uygulama</option></select>
        <input value={val} maxLength={120} placeholder={kind === 'site' ? 'chatgpt.com veya https://...' : 'notepad (.exe yazmayın)'} onChange={e => setVal(e.target.value)} onKeyDown={e => e.key === 'Enter' && val && add()} />
        <button className="sm go" disabled={busy || !val.trim()} onClick={add}>Ekle</button>
        <button className="sm" disabled={busy} title="Hazır listedeki tüm satırları etkinleştirir" onClick={() => act(async () => { await api('/api/restrict/rules/builtin-active', 'POST', { active: true }); await loadRules(); })}>Hazır listeyi sıfırla (hepsini aç)</button>
        <button className="sm" disabled={busy} title="Hazır listedeki tüm satırları kapatır (silmez); sizin eklediklerinize dokunmaz" onClick={() => act(async () => { await api('/api/restrict/rules/builtin-active', 'POST', { active: false }); await loadRules(); })}>Hazır listeyi kapat (hiçbiri engellenmesin)</button>
      </div>
      <details open><summary><b>Siteler</b> ({sites.filter(r => r.active).length}/{sites.length} etkin)</summary><table className="fm-table"><tbody>{sites.map(row)}</tbody></table></details>
      <details open><summary><b>Uygulamalar</b> ({apps.filter(r => r.active).length}/{apps.length} etkin)</summary><table className="fm-table"><tbody>{apps.map(row)}{!apps.length && <tr><td className="fm-muted">Henüz uygulama eklenmedi.</td></tr>}</tbody></table></details>
    </div>
    {!status.active && <div className="fm-card">
      <h3>Uygula</h3>
      <Targets devices={devices} mode={mode} setMode={setMode} picked={picked} setPicked={setPicked} />
      <div className="fm-row"><label>Süre (dakika)<input type="number" min="1" max="480" value={minutes} onChange={e => setMinutes(e.target.value)} /></label></div>
      <p className="fm-muted">Süre dolunca kısıtlama kendiliğinden kalkar. Öğrencide yönetici hakkı olmadığı için bu bir <b>caydırıcıdır</b>; bilinçli bir öğrenci proxy ayarını kapatabilir veya VPN kullanabilir — bu denemeler (proxy değişikliği) size raporlanır. Sınav güvenliği için gözetim de gerekir.</p>
      <div className="fm-actions"><button className="primary" disabled={!canStart || busy} onClick={() => act(async () => { await api('/api/restrict/start', 'POST', target); }, 'Kısıtlama başlatıldı.')}>🔒 Kısıtlamayı başlat</button>
        <span className="fm-muted">{activeCount} etkin kural</span></div>
      <h4>Hazır profiller</h4>
      <div className="fm-row ct-add"><input value={pname} maxLength={60} placeholder="Profil adı (örn. Sınav)" onChange={e => setPname(e.target.value)} />
        <button className="sm" disabled={busy || !pname.trim() || !canStart} onClick={() => act(async () => { await api('/api/restrict/profiles', 'POST', { name: pname, ...target }); setPname(''); await loadProfiles(); }, 'Profil kaydedildi.')}>Şu anki ayarı profil olarak kaydet</button></div>
      <table className="fm-table"><tbody>{profiles.map(p => <tr key={p.id}><td className="fm-dev">{p.name}</td><td className="fm-muted">{p.siteCount} site · {p.appCount} uygulama · {p.minutes} dk · {p.mode === 'all' ? 'tüm sınıf' : `${p.deviceIds.length} bilgisayar`}</td>
        <td><button className="sm go" disabled={busy} onClick={() => act(async () => { await api('/api/restrict/start', 'POST', { profileId: p.id }); }, `"${p.name}" uygulandı.`)}>Tek tıkla uygula</button> <button className="sm danger" onClick={() => act(async () => { await api(`/api/restrict/profiles/${p.id}`, 'DELETE'); await loadProfiles(); })}>Sil</button></td></tr>)}
        {!profiles.length && <tr><td className="fm-muted">Kayıtlı profil yok. Profil, kaydettiğiniz andaki listenin kopyasını saklar.</td></tr>}</tbody></table>
    </div>}
  </>;
}

function PickTab({ devices, preselected, flash }) {
  const [scope, setScope] = useState('all'); const [picked, setPicked] = useState(preselected || []);
  const [noRepeat, setNoRepeat] = useState(true); const [notify, setNotify] = useState(false);
  const [used, setUsed] = useState([]); const [res, setRes] = useState(null); const [busy, setBusy] = useState(false); const [spin, setSpin] = useState('');
  const go = async () => {
    setBusy(true);
    const online = devices.filter(d => d.online);
    let n = 0; const iv = setInterval(() => setSpin(online[n++ % Math.max(1, online.length)]?.display_name || ''), 70);
    try {
      const j = await api('/api/pick', 'POST', { scope, deviceIds: scope === 'selected' ? picked : undefined, excludeIds: noRepeat ? used : [], notify });
      await new Promise(r => setTimeout(r, 900));
      setRes(j); if (noRepeat) setUsed(u => [...u, j.deviceId]);
    } catch (e) { if (/kalmadı/.test(e.message)) flash?.('Herkes seçildi. "Listeyi sıfırla" ile yeniden başlayın.'); else flash?.(e.message); setRes(null); }
    finally { clearInterval(iv); setSpin(''); setBusy(false); }
  };
  return <div className="fm-card">
    <h3>🎲 Rastgele öğrenci (bilgisayar) seç</h3>
    <p className="fm-muted">Öğrenci adları sistemde olmadığı için bilgisayar adı seçilir. Yalnızca <b>bağlı</b> bilgisayarlar arasından seçilir.</p>
    <div className="bc-modes"><label><input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} /> Tüm bağlı bilgisayarlar</label>
      <label><input type="radio" checked={scope === 'selected'} onChange={() => setScope('selected')} /> Yalnızca seçtiklerim <small>({picked.length})</small></label></div>
    {scope === 'selected' && <div className="fm-device-list">{devices.map(d => <label key={d.id} className={`fm-device ${picked.includes(d.id) ? 'on' : ''}`}>
      <input type="checkbox" checked={picked.includes(d.id)} onChange={() => setPicked(p => p.includes(d.id) ? p.filter(x => x !== d.id) : [...p, d.id])} /><span>{d.display_name}</span></label>)}</div>}
    <div className="bc-modes"><label><input type="checkbox" checked={noRepeat} onChange={e => setNoRepeat(e.target.checked)} /> Aynı bilgisayar tekrar seçilmesin <small>({used.length} seçildi)</small></label>
      <label><input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} /> Seçilene "Sıra sende!" mesajı gönder</label></div>
    <div className="ct-pick">{busy ? <span className="ct-spin">{spin || '…'}</span> : res ? <><small>Seçilen</small><b>{res.name}</b></> : <span className="fm-muted">Henüz seçim yapılmadı</span>}</div>
    <div className="fm-actions"><button className="primary" disabled={busy || (scope === 'selected' && !picked.length)} onClick={go}>🎲 Seç</button>
      <button className="sm" disabled={busy || !used.length} onClick={() => { setUsed([]); setRes(null); }}>Listeyi sıfırla</button></div>
  </div>;
}

function PollTab({ devices, preselected, flash }) {
  const [q, setQ] = useState(''); const [opts, setOpts] = useState(['', '']); const [multi, setMulti] = useState(false); const [anon, setAnon] = useState(true);
  const [mode, setMode] = useState('all'); const [picked, setPicked] = useState(preselected || []); const [minutes, setMinutes] = useState(5);
  const [list, setList] = useState({ polls: [], activeId: null }); const [view, setView] = useState(null); const [viewId, setViewId] = useState(null); const [busy, setBusy] = useState(false);
  const [img, setImg] = useState(null);
  const alive = useRef(true); useEffect(() => () => { alive.current = false; }, []);
  const setFile = async (file) => { try { const r = await prepareImage(file); setImg(old => { old && URL.revokeObjectURL(old.url); return r; }); } catch (e) { flash?.(e.message); } };
  useEffect(() => {
    const on = (e) => { const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/')); if (f && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) { e.preventDefault(); setFile(f); } };
    window.addEventListener('paste', on); return () => window.removeEventListener('paste', on);
  }, []);
  const loadList = useCallback(() => api('/api/polls').then(j => { if (alive.current) { setList(j); setViewId(v => v || j.activeId || j.polls[0]?.id || null); } }).catch(() => {}), []);
  useEffect(() => { loadList(); const i = setInterval(loadList, 3000); return () => clearInterval(i); }, []);
  useEffect(() => { if (!viewId) { setView(null); return undefined; } const t = () => api('/api/polls/' + viewId).then(j => alive.current && setView(j)).catch(() => {}); t(); const i = setInterval(t, 1500); return () => clearInterval(i); }, [viewId]);
  const create = async () => {
    setBusy(true);
    try { const j = await api('/api/polls', 'POST', { question: q, options: opts.map(o => o.trim()), multi, anonymous: anon, mode, deviceIds: mode === 'selected' ? picked : undefined, minutes: Number(minutes), image: img?.data });
      setViewId(j.pollId); setQ(''); setOpts(['', '']); setImg(old => { old && URL.revokeObjectURL(old.url); return null; }); await loadList(); flash?.('Anket öğrencilere gönderildi.'); } catch (e) { flash?.(e.message); } finally { setBusy(false); }
  };
  const close = async () => { try { await api(`/api/polls/${view.id}/close`, 'POST', {}); await loadList(); } catch (e) { flash?.(e.message); } };
  const total = view ? Math.max(1, view.options.reduce((a, o) => a + o.count, 0)) : 1;
  const names = Object.fromEntries(devices.map(d => [d.id, d.display_name]));
  const active = !!list.activeId;
  return <>
    {view && <div className="fm-card">
      <h3>{view.open ? '📊 Canlı sonuçlar' : '📊 Sonuçlar (kapalı)'} — {view.question}</h3>
      <div className="fm-targets-bar"><b>{view.totalVoters}</b> oy{view.open && view.targetNow !== undefined ? ` / ${view.targetNow} bağlı bilgisayar` : ''} · {view.anonymous ? 'anonim (kim ne seçti gösterilmez)' : 'adlı'} · {view.multi ? 'çoklu seçim' : 'tek seçim'}</div>
      {view.options.map((o, i) => <div key={i} className="ct-bar"><span>{o.text}</span><div><i style={{ width: `${Math.round(o.count / total * 100)}%` }} /></div><b>{o.count}</b></div>)}
      {view.hasImage && <img className="ct-poll-img" alt="Anket görseli" src={`/api/polls/${view.id}/image`} />}
      {view.votes && <details><summary>Kim ne seçti</summary><table className="fm-table"><tbody>{view.votes.map(v => <tr key={v.deviceId}><td className="fm-dev">{names[v.deviceId] || v.name}</td><td>{v.choices.map(c => view.options[c]?.text).join(', ')}</td></tr>)}</tbody></table></details>}
      {view.open && <div className="fm-actions"><button className="danger" onClick={close}>■ Anketi kapat</button><span className="fm-muted">Süre bitince kendiliğinden kapanır.</span></div>}
    </div>}
    <div className="fm-card">
      <h3>Yeni anket / oylama</h3>
      {active && <div className="fm-error">Açık bir anket var; yenisini açmak için önce kapatın.</div>}
      <div className="fm-row"><label>Soru<input value={q} maxLength={300} onChange={e => setQ(e.target.value)} placeholder="Örn. Konuyu anladınız mı?" /></label></div>
      {opts.map((o, i) => <div key={i} className="fm-row ct-add"><input value={o} maxLength={100} placeholder={`Seçenek ${i + 1}`} onChange={e => setOpts(p => p.map((x, j) => j === i ? e.target.value : x))} />
        {opts.length > 2 && <button className="sm danger" onClick={() => setOpts(p => p.filter((_, j) => j !== i))}>Sil</button>}</div>)}
      <div className="fm-row"><b>Görsel (isteğe bağlı)</b>
        <div className="ct-add">
          <input type="file" accept="image/png,image/jpeg" onChange={e => { const f = e.target.files?.[0]; if (f) setFile(f); e.target.value = ''; }} />
          <small className="fm-muted">veya sayfada <b>Ctrl+V</b> ile ekran görüntüsü yapıştırın. PNG/JPG; otomatik küçültülür.</small></div>
        {img && <div className="ct-img-prev"><img alt="Önizleme" src={img.url} /><div><small className="fm-muted">{img.kb} KB — öğrencilere bu görsel gösterilecek</small><br /><button className="sm danger" onClick={() => setImg(old => { old && URL.revokeObjectURL(old.url); return null; })}>Görseli kaldır</button></div></div>}
      </div>
      <div className="fm-actions"><button className="sm" disabled={opts.length >= 8} onClick={() => setOpts(p => [...p, ''])}>+ Seçenek ekle</button>
        <button className="sm" onClick={() => setOpts(['Evet', 'Hayır'])}>Evet/Hayır</button></div>
      <div className="bc-modes"><label><input type="checkbox" checked={multi} onChange={e => setMulti(e.target.checked)} /> Birden fazla seçilebilsin</label>
        <label><input type="checkbox" checked={anon} onChange={e => setAnon(e.target.checked)} /> Anonim <small>(panelde kimin ne seçtiği gösterilmez)</small></label></div>
      <Targets devices={devices} mode={mode} setMode={setMode} picked={picked} setPicked={setPicked} />
      <div className="fm-row"><label>Süre (dakika)<input type="number" min="1" max="120" value={minutes} onChange={e => setMinutes(e.target.value)} /></label></div>
      <div className="fm-actions"><button className="primary" disabled={busy || active || !q.trim() || opts.some(o => !o.trim()) || (mode === 'selected' && !picked.length)} onClick={create}>📤 Anketi gönder</button></div>
    </div>
    {list.polls.length > 0 && <div className="fm-card"><h3>Son anketler</h3><table className="fm-table"><tbody>{list.polls.map(p => <tr key={p.id}>
      <td className="fm-dev">{p.question}</td><td className="fm-muted">{new Date(p.createdAt).toLocaleString('tr-TR')} · {p.voters} oy</td>
      <td>{p.open && <span className="badge pending">açık</span>} <button className="sm" onClick={() => setViewId(p.id)}>Sonuçlar</button></td></tr>)}</tbody></table></div>}
  </>;
}

function UsbTab() {
  const [ev, setEv] = useState([]);
  const load = useCallback(() => api('/api/usb/recent').then(j => setEv(j.events)).catch(() => {}), []);
  useEffect(() => { load(); const i = setInterval(load, 4000); return () => clearInterval(i); }, []);
  return <div className="fm-card">
    <h3>💾 USB uyarıları</h3>
    <p className="fm-muted">Bir bilgisayara USB bellek takıldığında/çıkarıldığında burada ve ekranın köşesinde uyarı görürsünüz. Bu özellik yalnızca <b>bildirir</b>; USB kullanımını engellemez (engelleme için öğrenci bilgisayarlarında yönetici düzeyinde bir hizmet gerekir).</p>
    <table className="fm-table"><tbody>{ev.map(e => <tr key={e.id}><td className="fm-dev">{e.name}</td><td>{e.action === 'inserted' ? '🔌 Takıldı' : 'Çıkarıldı'}</td>
      <td className="fm-muted">{e.drive}{e.label ? ` · ${e.label}` : ''}{e.sizeMb ? ` · ${Math.round(e.sizeMb / 1024)} GB` : ''}</td><td className="fm-muted">{new Date(e.at).toLocaleString('tr-TR')}</td></tr>)}
      {!ev.length && <tr><td className="fm-muted">Henüz USB olayı yok.</td></tr>}</tbody></table>
  </div>;
}

export default function ClassTools({ devices, preselected, flash }) {
  const [cfg, setCfg] = useState(null); const [tab, setTab] = useState('restrict');
  useEffect(() => { fetch('/api/classtools/config').then(async r => setCfg(r.ok ? await r.json() : false)).catch(() => setCfg(false)); }, []);
  if (cfg === null) return <main className="main"><div className="fm-card">Yükleniyor…</div></main>;
  if (cfg === false) return <main className="main"><div className="fm-card"><h3>Sınıf araçları kapalı</h3><p className="fm-muted">Bu özellik varsayılan olarak kapalıdır. Sunucu <code>.env</code> dosyasına <code>CLASSTOOLS_ENABLED=1</code> ekleyip sunucuyu yeniden başlatın.</p></div></main>;
  const T = [['restrict', '🚫 Site/Uygulama Kısıtlama'], ['pick', '🎲 Rastgele Seçim'], ['poll', '📊 Anket'], ['usb', '💾 USB Uyarıları']];
  return <main className="main">
    <div className="filters ct-tabs">{T.map(([k, t]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{t}</button>)}</div>
    {tab === 'restrict' && <RestrictTab devices={devices} preselected={preselected} flash={flash} />}
    {tab === 'pick' && <PickTab devices={devices} preselected={preselected} flash={flash} />}
    {tab === 'poll' && <PollTab devices={devices} preselected={preselected} flash={flash} />}
    {tab === 'usb' && <UsbTab />}
  </main>;
}
