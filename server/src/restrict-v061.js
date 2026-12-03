// Labora v0.6.1 adayı — Site/uygulama kara listesi ve kısıtlama oturumu.
// Sunucu: kural listesi, hazır YZ listesi, profiller, tek aktif oturum, Agent'a dağıtım, durum.
// Zorlama Agent'ta yapılır (yerel filtre proxy + işlem izleme): caydırıcıdır, yönetici düzeyi engel değildir.
import { randomBytes } from 'node:crypto';
import { domainToASCII } from 'node:url';
import net from 'node:net';
import { BUILTIN_AI_SITES, BUILTIN_AI_LIST_DATE } from './ai-domains.js';

const DISPATCH_MS = Math.max(300, Number(process.env.RESTRICT_DISPATCH_MS || 2000));
const RESEND_MS = Math.max(300, Number(process.env.RESTRICT_RESEND_MS || 4000));
const STALE_MS = Math.max(1000, Number(process.env.RESTRICT_STALE_MS || 30000));
const MAX_MINUTES = 480, MAX_CUSTOM_RULES = 300, MAX_SITES = 400, MAX_APPS = 50;
const PROTECTED_APPS = new Set(['explorer', 'winlogon', 'csrss', 'svchost', 'lsass', 'services', 'wininit', 'smss', 'dwm', 'system', 'idle',
  'sinifagent', 'node', 'postgres', 'taskhostw', 'sihost', 'ctfmon', 'fontdrvhost', 'conhost', 'runtimebroker', 'searchhost',
  'startmenuexperiencehost', 'textinputhost', 'shellexperiencehost', 'securityhealthservice', 'msmpeng', 'dllhost', 'lsm', 'registry']);

// "https://www.ChatGPT.com/abc?x" -> "chatgpt.com". Geçersizse null.
export function normalizeHost(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim().toLowerCase();
  if (!s || s.length > 300) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^[^@/]*@/, '');
  s = s.split(/[/?#\s]/)[0].replace(/:\d+$/, '').replace(/^\*\./, '').replace(/^www\./, '').replace(/\.$/, '');
  if (!s) return null;
  const ascii = domainToASCII(s);
  if (!ascii) return null;
  if (net.isIP(ascii)) return null;
  if (!/^(?=.{3,253}$)([a-z0-9-]{1,63}\.)+[a-z0-9-]{2,63}$/.test(ascii)) return null;
  if (/(^|\.)(localhost|local|internal)$/.test(ascii)) return null;
  return ascii;
}
export function normalizeApp(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase().replace(/\.exe$/, '');
  if (!/^[a-z0-9][a-z0-9 ._-]{0,59}$/.test(s)) return null;
  return s;
}

export async function registerRestrict({ app, pool, requireAuth, agents, notify, hooks, idRe }) {
  await pool.query(`CREATE TABLE IF NOT EXISTS restrict_rules(
    id SERIAL PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('site','app')), value TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('builtin','custom')), active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(kind,value))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS restrict_profiles(
    id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, minutes INT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('all','selected')),
    device_ids TEXT[] NOT NULL DEFAULT '{}', sites TEXT[] NOT NULL DEFAULT '{}', apps TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS restrict_sessions(
    id TEXT PRIMARY KEY, started_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL, mode TEXT NOT NULL,
    device_ids TEXT[] NOT NULL DEFAULT '{}', sites TEXT[] NOT NULL DEFAULT '{}', apps TEXT[] NOT NULL DEFAULT '{}',
    ended_at TIMESTAMPTZ, ended_reason TEXT)`);
  for (const d of BUILTIN_AI_SITES)
    await pool.query(`INSERT INTO restrict_rules(kind,value,source) VALUES('site',$1,'builtin') ON CONFLICT DO NOTHING`, [d]);

  const audit = (deviceId, type, detail) =>
    pool.query('INSERT INTO events(device_id,event_type,detail) VALUES($1,$2,$3)', [deviceId, type, JSON.stringify(detail)]).catch(() => {});
  const send = (id, obj) => { const w = agents.get(id); if (w && w.readyState === 1) { w.send(JSON.stringify(obj)); return true; } return false; };

  // ---- aktif oturum (bellek + DB) ----
  let S = null; // {id,mode,ids:Set|null,sites,apps,startedAt,endsAt,dev:Map}
  const devState = (id) => { let d = S.dev.get(id); if (!d) { d = { state: 'pending', lastSent: 0, lastReport: 0, blocked: new Map(), detail: '' }; S.dev.set(id, d); } return d; };
  const targeted = (id) => S && (S.mode === 'all' || S.ids.has(id));
  const remainingSec = () => Math.max(0, Math.floor((S.endsAt - Date.now()) / 1000));
  const applyMsg = () => ({ type: 'teacher.restrictApply', sessionId: S.id, remainingSec: remainingSec(), sites: S.sites, apps: S.apps });

  const loaded = await pool.query(`SELECT * FROM restrict_sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1`);
  if (loaded.rowCount) {
    const r = loaded.rows[0];
    if (new Date(r.ends_at).getTime() > Date.now())
      S = { id: r.id, mode: r.mode, ids: new Set(r.device_ids), sites: r.sites, apps: r.apps, startedAt: new Date(r.started_at).getTime(), endsAt: new Date(r.ends_at).getTime(), dev: new Map() };
    else await pool.query(`UPDATE restrict_sessions SET ended_at=NOW(),ended_reason='expired' WHERE id=$1`, [r.id]);
  }

  async function endSession(reason) {
    if (!S) return;
    const s = S; S = null;
    for (const id of agents.keys()) if (s.mode === 'all' || s.ids.has(id)) send(id, { type: 'teacher.restrictClear', sessionId: s.id });
    const totals = {};
    for (const [id, d] of s.dev) { let n = 0; for (const c of d.blocked.values()) n += c; if (n) totals[id] = n; }
    await pool.query(`UPDATE restrict_sessions SET ended_at=NOW(),ended_reason=$2 WHERE id=$1`, [s.id, reason]).catch(() => {});
    await audit(null, 'restrict.stop', { sessionId: s.id, reason, durationSec: Math.round((Date.now() - s.startedAt) / 1000), blockedAttempts: totals });
  }

  const timer = setInterval(() => {
    if (!S) return;
    const now = Date.now();
    if (now >= S.endsAt) { endSession('expired'); return; }
    for (const id of agents.keys()) {
      if (!targeted(id)) continue;
      const d = devState(id);
      if (d.state === 'applied' && now - d.lastReport > STALE_MS) d.state = 'pending';
      if ((d.state === 'pending' || d.state === 'failed') && now - d.lastSent >= (d.state === 'failed' ? Math.max(RESEND_MS, 15000) : RESEND_MS)) { d.lastSent = now; send(id, applyMsg()); }
    }
  }, DISPATCH_MS);
  timer.unref?.();
  app.addHook('onClose', async () => { clearInterval(timer); });

  hooks.online.push(async (id) => { if (targeted(id)) { const d = devState(id); d.state = 'pending'; d.lastSent = Date.now(); send(id, applyMsg()); } });
  hooks.message.push(async (id, m) => {
    if (m.type === 'agent.restrictState' && typeof m.sessionId === 'string') {
      if (!S || m.sessionId !== S.id) { // Agent'ta kalmış eski/bilinmeyen kısıtlama: kaldır
        if (m.state !== 'cleared') send(id, { type: 'teacher.restrictClear', sessionId: m.sessionId });
        return;
      }
      if (!targeted(id)) { send(id, { type: 'teacher.restrictClear', sessionId: m.sessionId }); return; }
      const d = devState(id); d.lastReport = Date.now();
      if (m.state === 'applied') d.state = 'applied';
      else if (m.state === 'failed') { d.state = 'failed'; d.detail = String(m.detail || '').slice(0, 120); }
      else if (m.state === 'cleared') d.state = 'pending';
    } else if (m.type === 'agent.restrictBlocked' && S && m.sessionId === S.id && targeted(id) && Array.isArray(m.items)) {
      const d = devState(id);
      for (const it of m.items.slice(0, 50)) {
        if (!it || typeof it.domain !== 'string' || it.domain.length > 253) continue;
        const n = Math.min(100000, Math.max(0, Math.trunc(Number(it.count) || 0)));
        if (!n) continue;
        if (!d.blocked.has(it.domain) && d.blocked.size >= 200) continue;
        d.blocked.set(it.domain, (d.blocked.get(it.domain) || 0) + n);
      }
    }
  });

  const rulesPayload = async () => {
    const r = await pool.query(`SELECT id,kind,value,source,active FROM restrict_rules ORDER BY source DESC,kind,value`);
    return r.rows;
  };
  const guard = { preHandler: requireAuth };

  app.get('/api/restrict/config', guard, async () => ({ enabled: true, builtinListDate: BUILTIN_AI_LIST_DATE, builtinCount: BUILTIN_AI_SITES.length }));
  app.get('/api/restrict/rules', guard, async () => ({ rules: await rulesPayload(), builtinListDate: BUILTIN_AI_LIST_DATE }));

  app.post('/api/restrict/rules', guard, async (req, reply) => {
    const kind = req.body?.kind === 'app' ? 'app' : 'site';
    const value = kind === 'site' ? normalizeHost(req.body?.value) : normalizeApp(req.body?.value);
    if (!value) return reply.code(400).send({ error: kind === 'site' ? 'Geçerli bir site adı yazın (örnek: chatgpt.com).' : 'Geçerli bir uygulama adı yazın (örnek: notepad).' });
    if (kind === 'app' && PROTECTED_APPS.has(value)) return reply.code(400).send({ error: 'Bu uygulama sistem için gereklidir; engellenemez.' });
    const cnt = await pool.query(`SELECT COUNT(*)::int AS n FROM restrict_rules WHERE source='custom'`);
    if (cnt.rows[0].n >= MAX_CUSTOM_RULES) return reply.code(409).send({ error: `En fazla ${MAX_CUSTOM_RULES} kendi kuralınız olabilir.` });
    const ex = await pool.query(`SELECT id,source,active FROM restrict_rules WHERE kind=$1 AND value=$2`, [kind, value]);
    if (ex.rowCount) {
      if (!ex.rows[0].active) { await pool.query(`UPDATE restrict_rules SET active=TRUE WHERE id=$1`, [ex.rows[0].id]); return reply.code(200).send({ ok: true, value, reactivated: true }); }
      return reply.code(409).send({ error: `${value} zaten listede.` });
    }
    await pool.query(`INSERT INTO restrict_rules(kind,value,source) VALUES($1,$2,'custom')`, [kind, value]);
    return reply.code(201).send({ ok: true, value });
  });
  app.post('/api/restrict/rules/:id/active', guard, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'Kural bulunamadı' });
    const r = await pool.query(`UPDATE restrict_rules SET active=$2 WHERE id=$1 RETURNING id`, [id, req.body?.active !== false]);
    return r.rowCount ? { ok: true } : reply.code(404).send({ error: 'Kural bulunamadı' });
  });
  app.delete('/api/restrict/rules/:id', guard, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'Kural bulunamadı' });
    const r = await pool.query(`DELETE FROM restrict_rules WHERE id=$1 AND source='custom' RETURNING id`, [id]);
    if (r.rowCount) return { ok: true };
    const ex = await pool.query(`SELECT source FROM restrict_rules WHERE id=$1`, [id]);
    return ex.rowCount ? reply.code(409).send({ error: 'Hazır liste satırı silinmez; kapatabilirsiniz.' }) : reply.code(404).send({ error: 'Kural bulunamadı' });
  });
  app.post('/api/restrict/rules/builtin-reset', guard, async () => {
    await pool.query(`UPDATE restrict_rules SET active=TRUE WHERE source='builtin'`);
    return { ok: true };
  });
  // Hazır listenin tamamını kapat/aç (kendi eklediğiniz satırlara dokunmaz). Silme yapmaz; geri açılabilir.
  app.post('/api/restrict/rules/builtin-active', guard, async (req, reply) => {
    if (typeof req.body?.active !== 'boolean') return reply.code(400).send({ error: 'active true/false olmalı.' });
    const r = await pool.query(`UPDATE restrict_rules SET active=$1 WHERE source='builtin'`, [req.body.active]);
    return { ok: true, changed: r.rowCount };
  });

  // ---- profiller: o anki ETKİN kuralların anlık görüntüsü + süre + hedef ----
  const activeLists = async () => {
    const r = await pool.query(`SELECT kind,value FROM restrict_rules WHERE active ORDER BY value`);
    return { sites: r.rows.filter(x => x.kind === 'site').map(x => x.value), apps: r.rows.filter(x => x.kind === 'app').map(x => x.value) };
  };
  const parseTarget = (body) => {
    const mode = body?.mode === 'selected' ? 'selected' : 'all';
    let ids = [];
    if (mode === 'selected') {
      if (!Array.isArray(body?.deviceIds) || body.deviceIds.length < 1 || body.deviceIds.length > 100 || !body.deviceIds.every(x => typeof x === 'string' && idRe.test(x))) return { error: 'Seçili bilgisayar listesi geçersiz.' };
      ids = [...new Set(body.deviceIds)];
    }
    const minutes = body?.minutes === undefined ? 60 : Number(body.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return { error: `Süre 1-${MAX_MINUTES} dakika olmalı.` };
    return { mode, ids, minutes };
  };
  app.get('/api/restrict/profiles', guard, async () => {
    const r = await pool.query(`SELECT id,name,minutes,mode,device_ids,array_length(sites,1) AS site_count,array_length(apps,1) AS app_count FROM restrict_profiles ORDER BY name`);
    return { profiles: r.rows.map(p => ({ id: p.id, name: p.name, minutes: p.minutes, mode: p.mode, deviceIds: p.device_ids, siteCount: p.site_count || 0, appCount: p.app_count || 0 })) };
  });
  app.post('/api/restrict/profiles', guard, async (req, reply) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 60) return reply.code(400).send({ error: 'Profil adı 1-60 karakter olmalı.' });
    const t = parseTarget(req.body); if (t.error) return reply.code(400).send({ error: t.error });
    const L = await activeLists();
    if (!L.sites.length && !L.apps.length) return reply.code(400).send({ error: 'Listede etkin kural yok.' });
    try {
      const r = await pool.query(`INSERT INTO restrict_profiles(name,minutes,mode,device_ids,sites,apps) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, [name, t.minutes, t.mode, t.ids, L.sites, L.apps]);
      return reply.code(201).send({ ok: true, id: r.rows[0].id });
    } catch (e) { if (e.code === '23505') return reply.code(409).send({ error: 'Bu adla bir profil var.' }); throw e; }
  });
  app.delete('/api/restrict/profiles/:id', guard, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send({ error: 'Profil bulunamadı' });
    const r = await pool.query(`DELETE FROM restrict_profiles WHERE id=$1 RETURNING id`, [id]);
    return r.rowCount ? { ok: true } : reply.code(404).send({ error: 'Profil bulunamadı' });
  });

  // ---- oturum ----
  app.post('/api/restrict/start', guard, async (req, reply) => {
    if (S) return reply.code(409).send({ error: 'Zaten aktif bir kısıtlama var. Önce serbest bırakın.' });
    let mode, ids, minutes, sites, apps, profileName = null;
    if (req.body?.profileId !== undefined) {
      const pid = Number(req.body.profileId);
      const p = Number.isInteger(pid) ? await pool.query(`SELECT * FROM restrict_profiles WHERE id=$1`, [pid]) : { rowCount: 0 };
      if (!p.rowCount) return reply.code(404).send({ error: 'Profil bulunamadı' });
      const r = p.rows[0]; mode = r.mode; ids = r.device_ids; minutes = r.minutes; sites = r.sites; apps = r.apps; profileName = r.name;
    } else {
      const t = parseTarget(req.body); if (t.error) return reply.code(400).send({ error: t.error });
      ({ mode, ids, minutes } = t); ({ sites, apps } = await activeLists());
    }
    if (!sites.length && !apps.length) return reply.code(400).send({ error: 'Listede etkin kural yok.' });
    if (sites.length > MAX_SITES || apps.length > MAX_APPS) return reply.code(400).send({ error: 'Liste çok uzun.' });
    const id = randomBytes(12).toString('hex'), startedAt = Date.now(), endsAt = startedAt + minutes * 60000;
    await pool.query(`INSERT INTO restrict_sessions(id,started_at,ends_at,mode,device_ids,sites,apps) VALUES($1,$2,$3,$4,$5,$6,$7)`, [id, new Date(startedAt), new Date(endsAt), mode, ids, sites, apps]);
    S = { id, mode, ids: new Set(ids), sites, apps, startedAt, endsAt, dev: new Map() };
    await audit(null, 'restrict.start', { sessionId: id, mode, deviceIds: ids, siteCount: sites.length, appCount: apps.length, minutes, profile: profileName });
    for (const aid of agents.keys()) if (targeted(aid)) { const d = devState(aid); d.lastSent = Date.now(); send(aid, applyMsg()); }
    return reply.code(201).send({ ok: true, sessionId: id });
  });
  app.post('/api/restrict/stop', guard, async (req, reply) => {
    if (!S) return reply.code(409).send({ error: 'Aktif kısıtlama yok.' });
    await endSession('teacher');
    return { ok: true };
  });
  app.get('/api/restrict/status', guard, async () => {
    if (!S) return { active: false };
    const ids = new Set(S.mode === 'selected' ? S.ids : []);
    if (S.mode === 'all') for (const id of agents.keys()) ids.add(id);
    for (const id of S.dev.keys()) ids.add(id);
    const names = ids.size ? (await pool.query(`SELECT id,display_name FROM devices WHERE id=ANY($1)`, [[...ids]])).rows : [];
    const nm = new Map(names.map(r => [r.id, r.display_name]));
    return {
      active: true, sessionId: S.id, mode: S.mode, startedAt: new Date(S.startedAt).toISOString(), endsAt: new Date(S.endsAt).toISOString(),
      remainingSec: remainingSec(), siteCount: S.sites.length, appCount: S.apps.length,
      devices: [...ids].sort().map(id => {
        const d = S.dev.get(id); const online = agents.has(id);
        const top = d ? [...d.blocked].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([domain, count]) => ({ domain, count })) : [];
        let total = 0; if (d) for (const c of d.blocked.values()) total += c;
        return { deviceId: id, name: nm.get(id) || id, state: !online ? 'offline' : (d?.state || 'pending'), detail: d?.detail || '', blockedTotal: total, top };
      })
    };
  });
  return { getActive: () => S, endSession };
}
