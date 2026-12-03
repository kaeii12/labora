// Labora v0.7 — Ders kaydı ve öğrenci ismi. Tek açık ders; öğretmen "İsim İste" ile dersi başlatır, "Dersi Bitir" ile kapatır.
// İsimler sunucuda (veritabanında) durur: Agent yeniden başlasa da isim kaybolmaz. Kısa kesintide soru çıkmaz;
// uzun kesintiden sonra Agent "Siz misiniz?" diye doğrulama sorar. Ders kaydı öğretmen bilgisayarındaki veritabanına yazılır.
import { randomBytes } from 'node:crypto';

const CONFIRM_MS = Math.max(200, Number(process.env.LESSON_CONFIRM_MS || 10 * 60_000));
const TICK_MS = Math.max(200, Number(process.env.LESSON_TICK_MS || 30_000));
const NAME_MIN = 2, NAME_MAX = 60, TITLE_MAX = 80;

// İsim temizliği: kontrol/yön değiştirici karakterleri at, boşlukları sadeleştir.
export const cleanName = (x) => String(x ?? '').normalize('NFC')
  .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '').replace(/\s+/g, ' ').trim();
const cleanTitle = (x) => cleanName(x).slice(0, TITLE_MAX);
const localDay = (d) => { const x = new Date(d); return x.getFullYear() * 10000 + (x.getMonth() + 1) * 100 + x.getDate(); };
export const nextLocalMidnight = (d) => { const x = new Date(d); return new Date(x.getFullYear(), x.getMonth(), x.getDate() + 1, 0, 0, 0, 0); };
export const staleLesson = (startedAt, now = Date.now()) => localDay(startedAt) < localDay(now);

// CSV: Excel (Türkçe) için ';' ayırıcı + UTF-8 BOM. '=', '+', '-', '@' ile başlayan hücreler formül sayılmasın diye başına ' konur.
const csvCell = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const csv = (rows) => '﻿' + rows.map(r => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
const p2 = (n) => String(n).padStart(2, '0');
const fmt = (d) => { if (!d) return ''; const x = new Date(d); return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())} ${p2(x.getHours())}:${p2(x.getMinutes())}:${p2(x.getSeconds())}`; };

export async function registerLessons({ app, pool, requireAuth, agents, notify, hooks, idRe }) {
  await pool.query(`CREATE TABLE IF NOT EXISTS lessons(
    id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ended_at TIMESTAMPTZ,
    end_reason TEXT, ask_all BOOLEAN NOT NULL DEFAULT FALSE, archived_at TIMESTAMPTZ)`);
  await pool.query(`ALTER TABLE lessons ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS lessons_one_active ON lessons((true)) WHERE ended_at IS NULL`);
  await pool.query(`CREATE TABLE IF NOT EXISTS lesson_students(
    lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE, device_id TEXT NOT NULL, device_name TEXT NOT NULL DEFAULT '',
    student_name TEXT, joined_at TIMESTAMPTZ, PRIMARY KEY(lesson_id,device_id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS lesson_events(
    id BIGSERIAL PRIMARY KEY, lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE, device_id TEXT,
    type TEXT NOT NULL, detail JSONB NOT NULL DEFAULT '{}', at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query(`CREATE INDEX IF NOT EXISTS lesson_events_lesson ON lesson_events(lesson_id,id)`);

  const guard = { preHandler: requireAuth };
  const send = (id, o) => { const w = agents.get(id); if (w && w.readyState === 1) { w.send(JSON.stringify(o)); return true; } return false; };
  const devName = async (id) => (await pool.query('SELECT display_name FROM devices WHERE id=$1', [id])).rows[0]?.display_name || id;
  const event = (lessonId, deviceId, type, detail = {}) =>
    pool.query('INSERT INTO lesson_events(lesson_id,device_id,type,detail) VALUES($1,$2,$3,$4)', [lessonId, deviceId, type, JSON.stringify(detail)]).catch(() => {});

  const active = async () => (await pool.query('SELECT id,title,started_at,ask_all FROM lessons WHERE ended_at IS NULL LIMIT 1')).rows[0] || null;
  const asked = new Set();            // bu derste isim istenen cihazlar (yalnızca bellek; ask_all kalıcıdır)
  const lastOffline = new Map();      // cihaz → son çevrimdışı olma zamanı (bellek)
  const rate = new Map();             // cihaz → son 60 sn içindeki isim gönderimleri

  async function summary(lesson) {
    if (!lesson) return { active: false };
    const st = (await pool.query(`SELECT s.device_id,s.device_name,s.student_name,s.joined_at,COALESCE(d.display_name,s.device_name) AS dn
      FROM lesson_students s LEFT JOIN devices d ON d.id=s.device_id WHERE s.lesson_id=$1 ORDER BY dn`, [lesson.id])).rows;
    const counts = new Map();
    for (const r of st) if (r.student_name) { const k = r.student_name.toLocaleLowerCase('tr'); counts.set(k, (counts.get(k) || 0) + 1); }
    return {
      active: true, id: lesson.id, title: lesson.title, startedAt: lesson.started_at, askAll: lesson.ask_all,
      students: st.map(r => ({ deviceId: r.device_id, deviceName: r.dn, name: r.student_name, joinedAt: r.joined_at, online: agents.has(r.device_id),
        duplicate: !!r.student_name && counts.get(r.student_name.toLocaleLowerCase('tr')) > 1 })),
    };
  }
  const push = async () => { const l = await active(); notify({ type: 'lesson.state', lesson: await summary(l) }); };

  const ask = (id, lesson, mode, name) => { asked.add(id); return send(id, { type: 'teacher.nameRequest', lessonId: lesson.id, mode, ...(name ? { name } : {}), ...(lesson.title ? { title: lesson.title } : {}) }); };

  async function ensureLesson(title) {
    let l = await active();
    if (l) return l;
    const id = 'ls_' + randomBytes(8).toString('hex');
    try { await pool.query('INSERT INTO lessons(id,title) VALUES($1,$2)', [id, cleanTitle(title)]); }
    catch (e) { if (e.code !== '23505') throw e; }
    asked.clear(); lastOffline.clear();
    return await active();
  }

  async function endLesson(reason, endedAt) {
    const l = await active();
    if (!l) return null;
    // Derste çevrimiçi olup hiç isim girmeyen bilgisayarlar "isim girilmedi" olarak kayda geçer.
    for (const id of agents.keys()) {
      await pool.query(`INSERT INTO lesson_students(lesson_id,device_id,device_name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [l.id, id, await devName(id)]);
    }
    await pool.query('UPDATE lessons SET ended_at=$2,end_reason=$3 WHERE id=$1', [l.id, endedAt || new Date(), reason]);
    for (const id of agents.keys()) send(id, { type: 'teacher.nameClose', lessonId: l.id });
    asked.clear(); lastOffline.clear(); rate.clear();
    notify({ type: 'lesson.state', lesson: { active: false } });
    notify({ type: 'lesson.ended', lessonId: l.id, reason });
    return l.id;
  }

  // Gece yarısı geçmiş açık ders otomatik kapanır (bitiş = başladığı günün gece yarısı).
  async function autoCloseIfStale() {
    const l = await active();
    if (l && staleLesson(l.started_at)) await endLesson('auto', nextLocalMidnight(l.started_at));
  }
  await autoCloseIfStale();
  setInterval(() => { autoCloseIfStale().catch(() => {}); }, TICK_MS).unref();

  // ---- Panel uçları ----
  app.get('/api/lessons/current', guard, async () => { await autoCloseIfStale(); return await summary(await active()); });

  app.post('/api/lessons/ask-name', guard, async (req, reply) => {
    const b = req.body || {};
    await autoCloseIfStale();
    const ids = b.deviceIds === undefined ? null : b.deviceIds;
    if (ids !== null && !(Array.isArray(ids) && ids.length >= 1 && ids.length <= 200 && ids.every(v => typeof v === 'string' && idRe.test(v))))
      return reply.code(400).send({ error: 'Bilgisayar listesi geçersiz.' });
    if (ids !== null) {
      const on = ids.filter(id => agents.has(id));
      if (!on.length) return reply.code(409).send({ error: 'Seçilen bilgisayar çevrimdışı.', offline: ids });
    }
    const l = await ensureLesson(b.title);
    if (!ids && b.title !== undefined) { const t = cleanTitle(b.title); if (t && t !== l.title) { await pool.query('UPDATE lessons SET title=$2 WHERE id=$1', [l.id, t]); l.title = t; } }
    let sent = 0, skipped = 0; const offline = [];
    if (ids === null) {
      if (!l.ask_all) await pool.query('UPDATE lessons SET ask_all=TRUE WHERE id=$1', [l.id]);
      const named = new Set((await pool.query('SELECT device_id FROM lesson_students WHERE lesson_id=$1 AND student_name IS NOT NULL', [l.id])).rows.map(r => r.device_id));
      for (const id of agents.keys()) {
        if (!b.force && named.has(id)) { skipped++; continue; }
        if (ask(id, l, 'ask')) sent++;
      }
    } else {
      for (const id of ids) { if (agents.has(id) && ask(id, l, 'ask')) sent++; else offline.push(id); }
    }
    await event(l.id, null, ids === null ? 'ask_all' : 'ask_selected', { sent, skipped, offline });
    await push();
    return { ok: true, lessonId: l.id, sent, skipped, offline };
  });

  app.put('/api/lessons/current', guard, async (req, reply) => {
    const l = await active();
    if (!l) return reply.code(409).send({ error: 'Açık ders yok.' });
    const t = cleanTitle((req.body || {}).title);
    await pool.query('UPDATE lessons SET title=$2 WHERE id=$1', [l.id, t]);
    await push();
    return { ok: true };
  });

  app.put('/api/lessons/current/students/:deviceId', guard, async (req, reply) => {
    const l = await active();
    if (!l) return reply.code(409).send({ error: 'Açık ders yok.' });
    const id = req.params.deviceId;
    if (!idRe.test(id)) return reply.code(400).send({ error: 'Geçersiz bilgisayar.' });
    const raw = (req.body || {}).name;
    if (raw !== undefined && raw !== null && typeof raw !== 'string') return reply.code(400).send({ error: 'İsim metin olmalı.' });
    const name = cleanName(raw);
    if (name && (name.length < NAME_MIN || name.length > NAME_MAX)) return reply.code(400).send({ error: `İsim ${NAME_MIN}-${NAME_MAX} karakter olmalı.` });
    if (!(await pool.query('SELECT 1 FROM devices WHERE id=$1', [id])).rowCount) return reply.code(404).send({ error: 'Bilgisayar bulunamadı.' });
    const before = (await pool.query('SELECT student_name FROM lesson_students WHERE lesson_id=$1 AND device_id=$2', [l.id, id])).rows[0]?.student_name || null;
    await pool.query(`INSERT INTO lesson_students(lesson_id,device_id,device_name,student_name,joined_at) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(lesson_id,device_id) DO UPDATE SET student_name=$4, joined_at=CASE WHEN $4 IS NULL THEN lesson_students.joined_at ELSE COALESCE(lesson_students.joined_at,$5) END`,
      [l.id, id, await devName(id), name || null, name ? new Date() : null]);
    await event(l.id, id, 'name_edited', { from: before, to: name || null });
    await push();
    return { ok: true };
  });

  app.post('/api/lessons/end', guard, async (req, reply) => {
    const id = await endLesson('teacher');
    if (!id) return reply.code(409).send({ error: 'Açık ders yok.' });
    return { ok: true, lessonId: id, ...(await detail(id)) };
  });

  async function detail(id) {
    const l = (await pool.query('SELECT id,title,started_at,ended_at,end_reason,archived_at FROM lessons WHERE id=$1', [id])).rows[0];
    if (!l) return null;
    const students = (await pool.query(`SELECT s.device_id,COALESCE(d.display_name,s.device_name) AS device_name,s.student_name,s.joined_at,
        (SELECT COUNT(*) FROM lesson_events e WHERE e.lesson_id=s.lesson_id AND e.device_id=s.device_id AND e.type='offline')::int AS offline_count
      FROM lesson_students s LEFT JOIN devices d ON d.id=s.device_id WHERE s.lesson_id=$1 ORDER BY 2`, [id])).rows;
    const events = (await pool.query(`SELECT e.id,e.device_id,COALESCE(d.display_name,e.device_id) AS device_name,e.type,e.detail,e.at
      FROM lesson_events e LEFT JOIN devices d ON d.id=e.device_id WHERE e.lesson_id=$1 ORDER BY e.id`, [id])).rows;
    return {
      lesson: { id: l.id, title: l.title, startedAt: l.started_at, endedAt: l.ended_at, endReason: l.end_reason, archivedAt: l.archived_at },
      students: students.map(r => ({ deviceId: r.device_id, deviceName: r.device_name, name: r.student_name, joinedAt: r.joined_at, offlineCount: r.offline_count })),
      events: events.map(r => ({ id: Number(r.id), deviceId: r.device_id, deviceName: r.device_name, type: r.type, detail: r.detail, at: r.at })),
    };
  }

  app.get('/api/lessons', guard, async (req) => {
    const archived = req.query?.archived === '1';
    const r = await pool.query(`SELECT l.id,l.title,l.started_at,l.ended_at,l.end_reason,l.archived_at,
        (SELECT COUNT(*) FROM lesson_students s WHERE s.lesson_id=l.id AND s.student_name IS NOT NULL)::int AS named,
        (SELECT COUNT(*) FROM lesson_students s WHERE s.lesson_id=l.id)::int AS total
      FROM lessons l WHERE l.ended_at IS NOT NULL AND ((l.archived_at IS NOT NULL)=$1) ORDER BY l.started_at DESC LIMIT 500`, [archived]);
    return { lessons: r.rows.map(x => ({ id: x.id, title: x.title, startedAt: x.started_at, endedAt: x.ended_at, endReason: x.end_reason, archivedAt: x.archived_at, named: x.named, total: x.total })) };
  });

  app.get('/api/lessons/:id', guard, async (req, reply) => {
    if (!idRe.test(req.params.id)) return reply.code(400).send({ error: 'Geçersiz ders.' });
    const d = await detail(req.params.id);
    if (!d) return reply.code(404).send({ error: 'Ders bulunamadı.' });
    return d;
  });

  app.get('/api/lessons/:id/csv', guard, async (req, reply) => {
    if (!idRe.test(req.params.id)) return reply.code(400).send({ error: 'Geçersiz ders.' });
    const d = await detail(req.params.id);
    if (!d) return reply.code(404).send({ error: 'Ders bulunamadı.' });
    const L = d.lesson, events = req.query?.kind === 'events';
    const T = { ask_all: 'Herkesten isim istendi', ask_selected: 'Seçili bilgisayardan isim istendi', name_set: 'İsim girildi', name_edited: 'İsim düzeltildi', name_changed: 'İsim değişti', offline: 'Çevrimdışı oldu', online: 'Geri geldi', confirm_yes: 'Doğrulama: evet', confirm_no: 'Doğrulama: hayır' };
    const rows = events
      ? [['Ders', 'Saat', 'Bilgisayar', 'Olay', 'Ayrıntı'], ...d.events.map(e => [L.title, fmt(e.at), e.deviceName || '', T[e.type] || e.type, e.detail && Object.keys(e.detail).length ? JSON.stringify(e.detail) : ''])]
      : [['Ders', 'Başlangıç', 'Bitiş', 'Bilgisayar', 'Öğrenci', 'Katılma saati', 'Çevrimdışı sayısı'],
        ...d.students.map(s => [L.title, fmt(L.startedAt), fmt(L.endedAt), s.deviceName, s.name || '(isim girilmedi)', fmt(s.joinedAt), s.offlineCount])];
    reply.header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="ders-${fmt(L.startedAt).slice(0, 10)}-${L.id.slice(3, 9)}${events ? '-olaylar' : ''}.csv"`);
    return csv(rows);
  });

  app.delete('/api/lessons/:id', guard, async (req, reply) => {
    if (!idRe.test(req.params.id)) return reply.code(400).send({ error: 'Geçersiz ders.' });
    const r = await pool.query('DELETE FROM lessons WHERE id=$1 AND ended_at IS NOT NULL', [req.params.id]);
    if (!r.rowCount) {
      const ex = await pool.query('SELECT ended_at FROM lessons WHERE id=$1', [req.params.id]);
      return ex.rowCount ? reply.code(409).send({ error: 'Açık ders silinemez; önce Dersi Bitir.' }) : reply.code(404).send({ error: 'Ders bulunamadı.' });
    }
    return { ok: true };
  });

  // ---- Agent olayları ----
  hooks.message.push(async (id, m) => {
    if (m.type !== 'agent.name' && m.type !== 'agent.nameConfirm') return;
    const l = await active();
    if (!l || m.lessonId !== l.id) return;
    const row = (await pool.query('SELECT student_name FROM lesson_students WHERE lesson_id=$1 AND device_id=$2', [l.id, id])).rows[0];
    // Yalnızca istenen (ya da dersin zaten kayıtlı) bilgisayarlardan isim kabul edilir.
    if (!(asked.has(id) || l.ask_all || row)) return;
    const now = Date.now(), arr = (rate.get(id) || []).filter(t => now - t < 60000);
    if (arr.length >= 10) return; arr.push(now); rate.set(id, arr);
    if (m.type === 'agent.nameConfirm') {
      if (!row?.student_name) return;
      if (m.ok === true) { await event(l.id, id, 'confirm_yes', { name: row.student_name }); send(id, { type: 'teacher.nameAck', lessonId: l.id, name: row.student_name }); }
      else { await event(l.id, id, 'confirm_no', { name: row.student_name }); ask(id, l, 'ask'); }
      return;
    }
    const name = typeof m.name === 'string' ? cleanName(m.name) : '';
    if (name.length < NAME_MIN || name.length > NAME_MAX) { send(id, { type: 'teacher.nameReject', lessonId: l.id, reason: `İsim ${NAME_MIN}-${NAME_MAX} karakter olmalı.` }); return; }
    await pool.query(`INSERT INTO lesson_students(lesson_id,device_id,device_name,student_name,joined_at) VALUES($1,$2,$3,$4,NOW())
      ON CONFLICT(lesson_id,device_id) DO UPDATE SET student_name=$4, joined_at=COALESCE(lesson_students.joined_at,NOW())`, [l.id, id, await devName(id), name]);
    await event(l.id, id, row?.student_name && row.student_name !== name ? 'name_changed' : 'name_set', { from: row?.student_name || null, to: name });
    send(id, { type: 'teacher.nameAck', lessonId: l.id, name });
    await push();
  });

  hooks.offline.push(async (id) => {
    const l = await active();
    if (!l) return;
    if (!(await pool.query('SELECT 1 FROM lesson_students WHERE lesson_id=$1 AND device_id=$2', [l.id, id])).rowCount) return;
    lastOffline.set(id, Date.now());
    await event(l.id, id, 'offline', {});
    await push();
  });

  hooks.online.push(async (id) => {
    const l = await active();
    if (!l) return;
    const row = (await pool.query('SELECT student_name FROM lesson_students WHERE lesson_id=$1 AND device_id=$2', [l.id, id])).rows[0];
    if (row) {
      let off = lastOffline.get(id);
      if (!off) { const e = (await pool.query(`SELECT type,at FROM lesson_events WHERE lesson_id=$1 AND device_id=$2 AND type IN ('offline','online') ORDER BY id DESC LIMIT 1`, [l.id, id])).rows[0]; if (e && e.type === 'offline') off = new Date(e.at).getTime(); }
      const gap = off ? Date.now() - off : 0;
      if (off) await event(l.id, id, 'online', { gapSec: Math.round(gap / 1000) });
      lastOffline.delete(id);
      if (row.student_name && gap > CONFIRM_MS) ask(id, l, 'confirm', row.student_name);
      else if (!row.student_name && (l.ask_all || asked.has(id))) ask(id, l, 'ask');
    } else if (l.ask_all || asked.has(id)) ask(id, l, 'ask');
    await push();
  });
}
