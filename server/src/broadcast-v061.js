// Labora v0.6.1 adayı — Öğretmen ekranı yayını (Screen Broadcast) + yüksek kaliteli izleme (hi-res watch)
//
// Yön: ÖĞRETMEN -> öğrenci. Mevcut "öğrenci ekranını öğretmene gösterme" akışından (/ws/agent -> /ws/viewer) tamamen ayrıdır.
//   /ws/broadcast/source  : yalnızca oturum açmış öğretmenin tarayıcısı (çerez + Origin) — JPEG kareleri gönderir
//   /ws/broadcast/watch   : yalnızca hedef öğrenci Agent'ları (cihaz anahtarı + hedef listesi) — kareleri alır
// Kareler sunucuda yeniden kodlanmaz; aynı bayt dizisi her izleyiciye iletilir. Mevcut Agent kontrol WebSocket'ine (kilit/güç/mesaj) dokunulmaz.
// BROADCAST_ENABLED=1 değilse hiçbir uç yoktur; /ws/broadcast/* bağlantıları kapatılır. Veritabanı tablosu gerekmez (bellek içi oturum).
import { WebSocketServer, WebSocket } from 'ws';
import { randomBytes } from 'node:crypto';

const intEnv = (n, d, lo, hi) => { const v = Number.parseInt(process.env[n] ?? '', 10); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };

export async function registerBroadcastV061({ app, pool, requireAuth, authorized, agents, server, keyDigest, constantEqual, enforcePairing, idRe }) {
  const enabled = process.env.BROADCAST_ENABLED === '1';
  const MAX_FRAME = intEnv('BROADCAST_MAX_FRAME_KB', 1024, 64, 8192) * 1024;     // tek kare üst sınırı
  const MAX_MINUTES = intEnv('BROADCAST_MAX_MINUTES', 240, 1, 1440);               // yayın üst süresi
  const NO_SOURCE_MS = intEnv('BROADCAST_SOURCE_WAIT_MS', 30_000, 1000, 300_000);  // kaynak bağlanmazsa
  const DISPATCH_MS = intEnv('BROADCAST_DISPATCH_MS', 1500, 200, 30_000);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME + 1024 });

  let session = null;
  const notifiedAt = new Map(); // deviceId -> son bildirim zamanı (yeniden gönderim sınırı)
  const failed = new Map();     // ip -> {n,t} (hatalı kimlik denemesi sınırı)

  const ID48 = /^[0-9a-f]{48}$/;
  const sendJson = (ws, o) => { try { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); } catch { /* bağlantı kapanıyor */ } };
  const audit = async (type, detail) => { try { await pool.query('INSERT INTO events(device_id,event_type,detail) VALUES(NULL,$1,$2)', [type, JSON.stringify(detail)]); } catch { /* denetim kaydı yayını durdurmaz */ } };
  const sameOrigin = (req) => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch { return false; } };
  const tooMany = (ip) => { const f = failed.get(ip); return !!f && Date.now() - f.t < 60_000 && f.n >= 20; };
  const noteFail = (ip) => { const f = failed.get(ip); if (!f || Date.now() - f.t >= 60_000) failed.set(ip, { n: 1, t: Date.now() }); else f.n++; };

  const eligible = (deviceId) => !!session && (session.allowLate || session.targets.has(deviceId));

  function statusBody() {
    if (!session) return { active: false };
    const ids = new Set(session.allowLate ? [...agents.keys(), ...session.joined] : session.targets);
    const devices = [...ids].map((id) => ({
      deviceId: id,
      state: session.watchers.has(id) ? 'watching' : session.declined.has(id) ? 'closedByStudent' : agents.has(id) ? 'notConnected' : 'offline',
    }));
    return {
      active: true, sessionId: session.id, state: session.source ? 'live' : 'waiting', mode: session.allowLate ? 'all' : 'selected',
      startedAt: session.startedAt, targetCount: devices.length, watching: session.watchers.size, sourceConnected: !!session.source,
      frames: session.frames, bytes: session.bytes, devices,
    };
  }

  async function endSession(reason) {
    const s = session; if (!s) return;
    session = null;
    clearTimeout(s.waitTimer); clearTimeout(s.maxTimer);
    for (const ws of s.watchers.values()) { sendJson(ws, { type: 'end', reason }); try { ws.close(1000, 'end'); } catch { /* kapalı */ } }
    try { s.source?.close(1000, 'end'); } catch { /* kapalı */ }
    const ids = s.allowLate ? [...agents.keys()] : [...s.targets];
    for (const id of ids) sendJson(agents.get(id), { type: 'teacher.broadcastStop', sessionId: s.id });
    notifiedAt.clear();
    await audit('broadcast.stop', { reason, frames: s.frames, watchers: s.joined.size, seconds: Math.round((Date.now() - s.startedAt) / 1000) });
  }

  // Hedef öğrencilere (yeniden bağlananlar dâhil) yayın başlangıcını bildirir. Agent aynı oturumu ikinci kez açmaz.
  const dispatchTimer = setInterval(() => {
    if (!session) return;
    const now = Date.now();
    const ids = session.allowLate ? [...agents.keys()] : [...session.targets];
    for (const id of ids) {
      if (session.watchers.has(id) || session.declined.has(id)) continue;
      const ws = agents.get(id); if (!ws || ws.readyState !== WebSocket.OPEN) continue;
      if (now - (notifiedAt.get(id) || 0) < 4000) continue;
      notifiedAt.set(id, now);
      sendJson(ws, { type: 'teacher.broadcastStart', sessionId: session.id, title: session.title });
    }
  }, DISPATCH_MS);
  const pingTimer = setInterval(() => {
    for (const ws of wss.clients) { if (ws.isAlive === false) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch { /* kapalı */ } }
  }, 15_000);
  dispatchTimer.unref(); pingTimer.unref();

  // WebSocket yükseltme: index.js /ws/broadcast/* için erken döner; burada karşılanır.
  server.on('upgrade', (req, socket, head) => {
    let url; try { url = new URL(req.url, 'http://localhost'); } catch { return; }
    if (!url.pathname.startsWith('/ws/broadcast/')) return;
    const reject = (code, text) => { try { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); } catch { /* */ } socket.destroy(); };
    if (!enabled) return reject(404, 'Not Found');
    const ip = req.socket.remoteAddress || '?';
    const accept = (kind, extra) => wss.handleUpgrade(req, socket, head, (ws) => { ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; }); wss.emit('connection', ws, kind, extra); });
    const sid = url.searchParams.get('session') || '';

    if (url.pathname === '/ws/broadcast/source') {
      if (!authorized(req)) return reject(401, 'Unauthorized');
      if (!sameOrigin(req)) return reject(403, 'Forbidden');
      if (!session || sid !== session.id) return reject(404, 'Not Found');
      if (session.source) return reject(409, 'Conflict');
      return accept('source');
    }
    if (url.pathname === '/ws/broadcast/watch') {
      if (tooMany(ip)) return reject(429, 'Too Many Requests');
      const device = url.searchParams.get('device') || '';
      const key = req.headers['x-agent-key'];
      (async () => {
        if (!idRe.test(device) || typeof key !== 'string' || key.length < 32 || !ID48.test(sid)) { noteFail(ip); return reject(401, 'Unauthorized'); }
        let ok = false;
        if (enforcePairing) {
          const r = (await pool.query(`SELECT c.key_hash,COALESCE(a.approved,FALSE) AS approved,COALESCE(a.blocked,FALSE) AS blocked FROM agent_credentials c LEFT JOIN agent_approvals a ON a.device_id=c.device_id WHERE c.device_id=$1`, [device])).rows[0];
          ok = !!r && constantEqual(keyDigest(key), r.key_hash) && r.approved && !r.blocked;
        } else ok = constantEqual(key, process.env.AGENT_PAIRING_KEY);
        if (!ok) { noteFail(ip); return reject(401, 'Unauthorized'); }
        // Anahtar doğrulandıktan sonra: oturum/hedef/çevrimiçi denetimi (hedef dışı cihaz yayını alamaz)
        if (!session || sid !== session.id) return reject(404, 'Not Found');
        if (!agents.has(device)) return reject(409, 'Conflict');          // kontrol kanalında hello yapmış (onaylı) cihaz olmalı
        if (!eligible(device)) return reject(403, 'Forbidden');
        accept('watch', { device });
      })().catch(() => reject(500, 'Error'));
      return;
    }
    reject(404, 'Not Found');
  });

  wss.on('connection', (ws, kind, extra) => {
    const s = session; if (!s) { ws.close(1000, 'end'); return; }
    if (kind === 'source') {
      s.source = ws; clearTimeout(s.waitTimer);
      ws.on('message', (raw, binary) => {
        if (!binary || session !== s) return;
        const n = raw.length;
        if (n < 4 || n > MAX_FRAME || raw[0] !== 0xff || raw[1] !== 0xd8) return; // yalnızca JPEG
        s.lastFrame = raw; s.frames++; s.bytes += n;
        for (const w of s.watchers.values()) if (w.readyState === WebSocket.OPEN && w.bufferedAmount < 768 * 1024) w.send(raw, { binary: true }); // yavaş izleyici kare atlar
      });
      ws.on('close', () => { if (session === s) endSession('source-closed'); });
      ws.on('error', () => {});
      return;
    }
    // watch
    const device = extra.device;
    const prev = s.watchers.get(device); if (prev && prev !== ws) { try { prev.close(1000, 'replaced'); } catch { /* */ } }
    s.watchers.set(device, ws); s.joined.add(device); s.declined.delete(device);
    sendJson(ws, { type: 'hello', sessionId: s.id });
    if (s.lastFrame) { try { ws.send(s.lastFrame, { binary: true }); } catch { /* */ } }
    ws.on('message', () => { /* öğrenciden gelen hiçbir veri kullanılmaz (salt okunur) */ });
    ws.on('close', (code, reason) => {
      if (s.watchers.get(device) === ws) s.watchers.delete(device);
      if (session === s && code === 1000 && String(reason) === 'student-closed') s.declined.add(device); // öğrenci pencereyi kapattı: tekrar zorlanmaz
    });
    ws.on('error', () => {});
  });

  if (!enabled) { app.log.info('Yayın modülü (v0.6.1) kapalı (BROADCAST_ENABLED=1 değil)'); return { enabled: false }; }

  const originOk = (req, reply) => { if (!sameOrigin(req)) { reply.code(403).send({ error: 'Geçersiz kaynak' }); return false; } return true; };

  app.get('/api/broadcast/config', { preHandler: requireAuth }, async () => ({ enabled: true, maxMinutes: MAX_MINUTES, maxFrameKB: MAX_FRAME / 1024 }));
  app.get('/api/broadcast/status', { preHandler: requireAuth }, async () => statusBody());

  app.post('/api/broadcast/start', { preHandler: requireAuth }, async (req, reply) => {
    if (!originOk(req, reply)) return;
    if (session) return reply.code(409).send({ error: 'Zaten aktif bir yayın var', sessionId: session.id });
    const b = req.body || {};
    const mode = b.mode === 'selected' ? 'selected' : 'all';
    let targets = new Set();
    if (mode === 'selected') {
      if (!Array.isArray(b.deviceIds) || b.deviceIds.length < 1 || b.deviceIds.length > 200 || !b.deviceIds.every((x) => typeof x === 'string' && idRe.test(x)))
        return reply.code(400).send({ error: 'Seçili öğrenci listesi geçersiz' });
      targets = new Set(b.deviceIds);
    } else if (agents.size === 0) return reply.code(409).send({ error: 'Bağlı öğrenci bilgisayarı yok' });
    const title = typeof b.title === 'string' ? b.title.slice(0, 80) : '';
    const s = { id: randomBytes(24).toString('hex'), title, allowLate: mode === 'all', targets, startedAt: Date.now(), source: null, watchers: new Map(), joined: new Set(), declined: new Set(), lastFrame: null, frames: 0, bytes: 0 };
    s.waitTimer = setTimeout(() => { if (session === s && !s.source) endSession('no-source'); }, NO_SOURCE_MS);
    s.maxTimer = setTimeout(() => { if (session === s) endSession('max-duration'); }, MAX_MINUTES * 60_000);
    session = s;
    await audit('broadcast.start', { mode, targets: mode === 'all' ? agents.size : targets.size });
    return reply.code(201).send({ sessionId: s.id, sourcePath: `/ws/broadcast/source?session=${s.id}` });
  });

  app.post('/api/broadcast/stop', { preHandler: requireAuth }, async (req, reply) => {
    if (!originOk(req, reply)) return;
    if (!session) return { ok: true, active: false };
    await endSession('teacher-stopped');
    return { ok: true, active: false };
  });

  // Yüksek kaliteli büyütme: öğretmen bir öğrencinin ekranını büyütünce o Agent geçici olarak daha büyük/sık kare gönderir.
  // Agent kendi kendine 45 sn sonra eski haline döner; panel 30 sn'de bir tazeler (öğretmen çıkarsa otomatik kapanır).
  app.post('/api/watch', { preHandler: requireAuth }, async (req, reply) => {
    if (!originOk(req, reply)) return;
    const b = req.body || {};
    if (typeof b.deviceId !== 'string' || !idRe.test(b.deviceId) || typeof b.on !== 'boolean') return reply.code(400).send({ error: 'Geçersiz istek' });
    const ws = agents.get(b.deviceId);
    if (!ws || ws.readyState !== WebSocket.OPEN) return reply.code(409).send({ error: 'Cihaz çevrimdışı' });
    sendJson(ws, { type: 'teacher.watch', on: b.on });
    return { ok: true };
  });

  app.addHook('onClose', async () => { clearInterval(dispatchTimer); clearInterval(pingTimer); await endSession('server-closing').catch(() => {}); });
  app.log.info('Yayın modülü (v0.6.1 adayı) etkin');
  return { enabled: true };
}
