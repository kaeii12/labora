// Labora v0.6.1 adayı — Anlık anket/oylama. Tek açık anket; Agent'a pencere açar; oylar bilgisayar bazlıdır.
import { randomBytes, timingSafeEqual } from 'node:crypto';

const MAX_IMAGE = 1_000_000; // panel resmi küçültüp gönderir; sunucu yine de sınırlar
const sniff = (b) => (b.length > 100 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) ? 'image/png'
  : (b.length > 100 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ? 'image/jpeg' : null;

const DISPATCH_MS = Math.max(300, Number(process.env.POLL_DISPATCH_MS || 2000));
const RESEND_MS = Math.max(300, Number(process.env.POLL_RESEND_MS || 5000));

export async function registerPoll({ app, pool, requireAuth, agents, hooks, idRe }) {
  await pool.query(`CREATE TABLE IF NOT EXISTS polls(
    id TEXT PRIMARY KEY, question TEXT NOT NULL, options JSONB NOT NULL, multi BOOLEAN NOT NULL DEFAULT FALSE,
    anonymous BOOLEAN NOT NULL DEFAULT TRUE, mode TEXT NOT NULL, device_ids TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ends_at TIMESTAMPTZ NOT NULL, closed_at TIMESTAMPTZ, closed_reason TEXT)`);
  await pool.query(`ALTER TABLE polls ADD COLUMN IF NOT EXISTS image BYTEA`);
  await pool.query(`ALTER TABLE polls ADD COLUMN IF NOT EXISTS image_type TEXT`);
  await pool.query(`ALTER TABLE polls ADD COLUMN IF NOT EXISTS image_token TEXT`);
  await pool.query(`ALTER TABLE polls ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`); // v0.7: "Geçmişi temizle" arşivi
  await pool.query(`CREATE TABLE IF NOT EXISTS poll_votes(
    poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE, device_id TEXT NOT NULL, choices INT[] NOT NULL,
    voted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(poll_id,device_id))`);

  const send = (id, o) => { const w = agents.get(id); if (w && w.readyState === 1) { w.send(JSON.stringify(o)); return true; } return false; };
  const audit = (type, detail) => pool.query('INSERT INTO events(device_id,event_type,detail) VALUES(NULL,$1,$2)', [type, JSON.stringify(detail)]).catch(() => {});

  let P = null; // {id,question,options,multi,anonymous,mode,ids:Set,endsAt,sent:Map(dev→ts),dismissed:Set,voted:Set}
  const load = async () => {
    const r = await pool.query(`SELECT id,question,options,multi,anonymous,mode,device_ids,ends_at,image_type,image_token,(image IS NOT NULL) AS has_image FROM polls WHERE closed_at IS NULL ORDER BY created_at DESC LIMIT 1`);
    if (!r.rowCount) return;
    const x = r.rows[0];
    if (new Date(x.ends_at).getTime() <= Date.now()) { await pool.query(`UPDATE polls SET closed_at=NOW(),closed_reason='expired' WHERE id=$1`, [x.id]); return; }
    const v = await pool.query(`SELECT device_id FROM poll_votes WHERE poll_id=$1`, [x.id]);
    P = { id: x.id, question: x.question, options: x.options, multi: x.multi, anonymous: x.anonymous, mode: x.mode, ids: new Set(x.device_ids), endsAt: new Date(x.ends_at).getTime(), sent: new Map(), dismissed: new Set(), voted: new Set(v.rows.map(a => a.device_id)), imageToken: x.has_image ? x.image_token : null, imageType: x.has_image ? x.image_type : null };
  };
  await load();

  const targeted = (id) => P && (P.mode === 'all' || P.ids.has(id));
  const openMsg = () => ({ type: 'teacher.pollOpen', pollId: P.id, question: P.question, options: P.options, multi: P.multi, remainingSec: Math.max(1, Math.floor((P.endsAt - Date.now()) / 1000)), ...(P.imageToken ? { image: { token: P.imageToken, type: P.imageType } } : {}) });

  async function closePoll(reason) {
    if (!P) return;
    const p = P; P = null;
    for (const id of agents.keys()) if (p.mode === 'all' || p.ids.has(id)) send(id, { type: 'teacher.pollClose', pollId: p.id });
    await pool.query(`UPDATE polls SET closed_at=NOW(),closed_reason=$2 WHERE id=$1`, [p.id, reason]).catch(() => {});
    await audit('poll.close', { pollId: p.id, reason, voted: p.voted.size });
  }
  const timer = setInterval(() => {
    if (!P) return;
    const now = Date.now();
    if (now >= P.endsAt) { closePoll('expired'); return; }
    for (const id of agents.keys()) {
      if (!targeted(id) || P.voted.has(id) || P.dismissed.has(id)) continue;
      if (now - (P.sent.get(id) || 0) >= RESEND_MS) { P.sent.set(id, now); send(id, openMsg()); }
    }
  }, DISPATCH_MS);
  timer.unref?.();
  app.addHook('onClose', async () => { clearInterval(timer); });
  hooks.online.push(async (id) => { if (P && targeted(id) && !P.voted.has(id) && !P.dismissed.has(id)) { P.sent.set(id, Date.now()); send(id, openMsg()); } });

  hooks.message.push(async (id, m) => {
    if (!P || typeof m.pollId !== 'string' || m.pollId !== P.id || !targeted(id)) return;
    if (m.type === 'agent.pollDismiss') { P.dismissed.add(id); return; }
    if (m.type !== 'agent.pollVote' || P.voted.has(id)) return;
    if (!Array.isArray(m.choices)) return;
    const ch = [...new Set(m.choices.map(Number))];
    if (!ch.length || ch.some(c => !Number.isInteger(c) || c < 0 || c >= P.options.length)) return;
    if (!P.multi && ch.length !== 1) return;
    const r = await pool.query(`INSERT INTO poll_votes(poll_id,device_id,choices) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING device_id`, [P.id, id, ch.sort((a, b) => a - b)]);
    if (r.rowCount) { P.voted.add(id); P.dismissed.delete(id); send(id, { type: 'teacher.pollVoted', pollId: P.id }); }
  });

  const guard = { preHandler: requireAuth };
  async function results(pollRow, forceNames) {
    const votes = (await pool.query(`SELECT v.device_id,v.choices,COALESCE(d.display_name,v.device_id) AS name FROM poll_votes v LEFT JOIN devices d ON d.id=v.device_id WHERE v.poll_id=$1 ORDER BY v.voted_at`, [pollRow.id])).rows;
    const counts = pollRow.options.map(() => 0);
    for (const v of votes) for (const c of v.choices) counts[c]++;
    const out = {
      hasImage: !!pollRow.has_image,
      id: pollRow.id, question: pollRow.question, multi: pollRow.multi, anonymous: pollRow.anonymous, mode: pollRow.mode,
      open: !pollRow.closed_at, endsAt: new Date(pollRow.ends_at).toISOString(), createdAt: new Date(pollRow.created_at).toISOString(),
      options: pollRow.options.map((t, i) => ({ text: t, count: counts[i] })), totalVoters: votes.length,
      targetCount: pollRow.mode === 'selected' ? pollRow.device_ids.length : null
    };
    // Anonim ankette panele cihaz-seçenek eşleşmesi VERİLMEZ (veritabanında cihaz kaydı tekrar oyu önlemek için tutulur).
    if (!pollRow.anonymous || forceNames) out.votes = votes.map(v => ({ deviceId: v.device_id, name: v.name, choices: v.choices }));
    return out;
  }

  app.post('/api/polls', { preHandler: requireAuth, bodyLimit: 2_500_000 }, async (req, reply) => {
    if (P) return reply.code(409).send({ error: 'Açık bir anket var. Önce kapatın.' });
    const b = req.body || {};
    const question = typeof b.question === 'string' ? b.question.trim() : '';
    if (!question || question.length > 300) return reply.code(400).send({ error: 'Soru 1-300 karakter olmalı.' });
    if (!Array.isArray(b.options) || b.options.length < 2 || b.options.length > 8) return reply.code(400).send({ error: 'Seçenek sayısı 2-8 olmalı.' });
    const options = b.options.map(o => (typeof o === 'string' ? o.trim() : ''));
    if (options.some(o => !o || o.length > 100) || new Set(options.map(o => o.toLowerCase())).size !== options.length) return reply.code(400).send({ error: 'Seçenekler boş olmamalı, 100 karakteri aşmamalı ve birbirinden farklı olmalı.' });
    const mode = b.mode === 'selected' ? 'selected' : 'all';
    let ids = [];
    if (mode === 'selected') {
      if (!Array.isArray(b.deviceIds) || b.deviceIds.length < 1 || b.deviceIds.length > 100 || !b.deviceIds.every(x => typeof x === 'string' && idRe.test(x))) return reply.code(400).send({ error: 'Seçili bilgisayar listesi geçersiz.' });
      ids = [...new Set(b.deviceIds)];
    }
    const minutes = b.minutes === undefined ? 5 : Number(b.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) return reply.code(400).send({ error: 'Süre 1-120 dakika olmalı.' });
    let img = null, imgType = null, imgToken = null;
    if (b.image !== undefined && b.image !== null && b.image !== '') {
      if (typeof b.image !== 'string' || b.image.length > 1_400_000) return reply.code(400).send({ error: 'Görsel çok büyük (en fazla ~1 MB).' });
      const raw = b.image.replace(/^data:image\/(png|jpeg|jpg);base64,/i, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return reply.code(400).send({ error: 'Görsel okunamadı.' });
      img = Buffer.from(raw, 'base64');
      if (img.length > MAX_IMAGE) return reply.code(400).send({ error: 'Görsel çok büyük (en fazla 1 MB).' });
      imgType = sniff(img);
      if (!imgType) return reply.code(400).send({ error: 'Yalnızca PNG veya JPG görsel kabul edilir.' });
      imgToken = randomBytes(24).toString('hex');
    }
    const id = randomBytes(12).toString('hex'), endsAt = Date.now() + minutes * 60000;
    await pool.query(`INSERT INTO polls(id,question,options,multi,anonymous,mode,device_ids,ends_at,image,image_type,image_token) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, question, JSON.stringify(options), !!b.multi, b.anonymous !== false, mode, ids, new Date(endsAt), img, imgType, imgToken]);
    P = { id, question, options, multi: !!b.multi, anonymous: b.anonymous !== false, mode, ids: new Set(ids), endsAt, sent: new Map(), dismissed: new Set(), voted: new Set(), imageToken: imgToken, imageType: imgType };
    await audit('poll.open', { pollId: id, mode, deviceIds: ids, options: options.length, multi: !!b.multi, minutes, imageBytes: img ? img.length : 0 });
    for (const aid of agents.keys()) if (targeted(aid)) { P.sent.set(aid, Date.now()); send(aid, openMsg()); }
    return reply.code(201).send({ ok: true, pollId: id });
  });
  app.get('/api/polls', guard, async () => {
    const r = await pool.query(`SELECT id,question,created_at,closed_at,(SELECT COUNT(*)::int FROM poll_votes v WHERE v.poll_id=polls.id) AS voters FROM polls WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 20`);
    return { polls: r.rows.map(x => ({ id: x.id, question: x.question, createdAt: x.created_at, open: !x.closed_at, voters: x.voters })), activeId: P?.id || null };
  });
  app.get('/api/polls/:id', guard, async (req, reply) => {
    if (!/^[0-9a-f]{24}$/.test(req.params.id)) return reply.code(404).send({ error: 'Anket bulunamadı' });
    const r = await pool.query(`SELECT id,question,options,multi,anonymous,mode,device_ids,created_at,ends_at,closed_at,(image IS NOT NULL) AS has_image FROM polls WHERE id=$1`, [req.params.id]);
    if (!r.rowCount) return reply.code(404).send({ error: 'Anket bulunamadı' });
    const out = await results(r.rows[0], false);
    if (P && P.id === out.id) { out.targetNow = [...agents.keys()].filter(targeted).length; out.dismissed = P.dismissed.size; }
    return out;
  });
  // Öğretmen paneli için görsel
  app.get('/api/polls/:id/image', guard, async (req, reply) => {
    if (!/^[0-9a-f]{24}$/.test(req.params.id)) return reply.code(404).send({ error: 'Görsel yok' });
    const r = await pool.query(`SELECT image,image_type FROM polls WHERE id=$1 AND image IS NOT NULL`, [req.params.id]);
    if (!r.rowCount) return reply.code(404).send({ error: 'Görsel yok' });
    return reply.header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'private, max-age=3600').type(r.rows[0].image_type).send(r.rows[0].image);
  });
  // Agent için görsel: yalnızca AÇIK anket + kontrol kanalından verilen tek kullanımlık anahtar. Anket kapanınca çalışmaz.
  app.get('/api/poll-image/:id', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const t = req.query?.t;
    const okId = P && P.id === req.params.id && P.imageToken;
    let okTok = false;
    if (okId && typeof t === 'string' && t.length === P.imageToken.length) { try { okTok = timingSafeEqual(Buffer.from(t), Buffer.from(P.imageToken)); } catch { okTok = false; } }
    if (!okTok) return reply.code(404).send({ error: 'Görsel yok' });
    const r = await pool.query(`SELECT image,image_type FROM polls WHERE id=$1 AND image IS NOT NULL`, [P.id]);
    if (!r.rowCount) return reply.code(404).send({ error: 'Görsel yok' });
    return reply.header('X-Content-Type-Options', 'nosniff').type(r.rows[0].image_type).send(r.rows[0].image);
  });
  app.post('/api/polls/:id/close', guard, async (req, reply) => {
    if (!P || P.id !== req.params.id) return reply.code(409).send({ error: 'Bu anket açık değil.' });
    await closePoll('teacher');
    return { ok: true };
  });
}
