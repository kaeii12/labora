// Labora v0.6.1 adayı — Rastgele bilgisayar seçimi ve USB takıldı uyarısı.
import { randomInt } from 'node:crypto';

export async function registerTools({ app, pool, requireAuth, agents, notify, hooks, idRe }) {
  // v0.7: "Geçmişi temizle" arşivi. Mevcut `events` tablosuna DOKUNMAZ (sütun eklemek tablo sahibi gerektirir); ayrı küçük tablo kullanır.
  await pool.query(`CREATE TABLE IF NOT EXISTS events_archive(event_id BIGINT PRIMARY KEY, archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  const guard = { preHandler: requireAuth };
  const audit = (deviceId, type, detail) => pool.query('INSERT INTO events(device_id,event_type,detail) VALUES($1,$2,$3)', [deviceId, type, JSON.stringify(detail)]).catch(() => {});

  // ---- Rastgele seçim (durumsuz: tekrarsız seçim için panel excludeIds gönderir) ----
  app.post('/api/pick', guard, async (req, reply) => {
    const b = req.body || {};
    const scope = b.scope === 'selected' ? 'selected' : 'all';
    const list = (x) => (Array.isArray(x) && x.length <= 200 && x.every(v => typeof v === 'string' && idRe.test(v))) ? x : null;
    const exclude = new Set(b.excludeIds === undefined ? [] : (list(b.excludeIds) || []));
    let pool_ = [...agents.keys()];
    if (scope === 'selected') {
      const ids = list(b.deviceIds);
      if (!ids || !ids.length) return reply.code(400).send({ error: 'Seçili bilgisayar listesi geçersiz.' });
      const set = new Set(ids); pool_ = pool_.filter(id => set.has(id));
    }
    const candidates = pool_.filter(id => !exclude.has(id));
    if (!candidates.length) return reply.code(409).send({ error: pool_.length ? 'Seçilebilecek başka bilgisayar kalmadı.' : 'Çevrimiçi bilgisayar yok.', exhausted: pool_.length > 0 });
    const deviceId = candidates[randomInt(candidates.length)];
    const nm = (await pool.query(`SELECT display_name FROM devices WHERE id=$1`, [deviceId])).rows[0]?.display_name || deviceId;
    if (b.notify) { const w = agents.get(deviceId); if (w && w.readyState === 1) w.send(JSON.stringify({ type: 'teacher.message', text: 'Sıra sende!' })); }
    await audit(deviceId, 'pick.selected', { candidates: candidates.length, notified: !!b.notify });
    return { ok: true, deviceId, name: nm, candidates: candidates.length };
  });

  // ---- USB takıldı uyarısı (yalnızca uyarı; engelleme yok) ----
  const rate = new Map(); // deviceId -> [timestamps]
  hooks.message.push(async (id, m) => {
    if (m.type !== 'agent.usb') return;
    if (m.action !== 'inserted' && m.action !== 'removed') return;
    const now = Date.now(), arr = (rate.get(id) || []).filter(t => now - t < 60000);
    if (arr.length >= 10) return; arr.push(now); rate.set(id, arr);
    const drive = typeof m.drive === 'string' && /^[A-Za-z]:?\\?$/.test(m.drive) ? m.drive.slice(0, 3) : '?';
    const label = typeof m.label === 'string' ? m.label.replace(/[\u0000-\u001f]/g, '').slice(0, 40) : '';
    const sizeMb = Number.isFinite(Number(m.sizeMb)) ? Math.max(0, Math.min(1e9, Math.trunc(Number(m.sizeMb)))) : 0;
    const name = (await pool.query(`SELECT display_name FROM devices WHERE id=$1`, [id])).rows[0]?.display_name || id;
    await audit(id, 'usb.' + m.action, { drive, label, sizeMb });
    notify({ type: 'usb.alert', deviceId: id, name, action: m.action, drive, label, sizeMb, at: new Date().toISOString() });
  });
  app.get('/api/usb/recent', guard, async () => {
    const r = await pool.query(`SELECT e.id,e.device_id,e.event_type,e.detail,e.created_at,COALESCE(d.display_name,e.device_id) AS name
      FROM events e LEFT JOIN devices d ON d.id=e.device_id WHERE e.event_type IN ('usb.inserted','usb.removed') AND NOT EXISTS (SELECT 1 FROM events_archive x WHERE x.event_id=e.id) ORDER BY e.id DESC LIMIT 50`);
    return { events: r.rows.map(x => ({ id: x.id, deviceId: x.device_id, name: x.name, action: x.event_type.slice(4), drive: x.detail?.drive, label: x.detail?.label, sizeMb: x.detail?.sizeMb, at: x.created_at })) };
  });
}
