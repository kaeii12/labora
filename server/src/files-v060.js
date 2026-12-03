// Labora v0.6.0 — Dosya gönderme ve toplama modülü.
// Mevcut sisteme EKLENİR: WebSocket protokolü, eşleştirme ve ekran paylaşımı kodu değişmez.
// Varsayılan KAPALI (FILES_ENABLED=1 ile açılır). Tablolar migrations/0600_file_transfers.sql ile ayrıca oluşturulur.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import {
  extOf, sanitizeFileName, sanitizeFolderName, parseAllowed, checkNameAndMime, sniffContent,
  Semaphore, Inspector, newId, ID48, writeZip,
} from './files-lib.js';

const WS_OPEN = 1;
const int = (v, d, min, max) => { const n = Number.parseInt(v ?? '', 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };

export async function registerFilesV060({ app, pool, requireAuth, agents, notify, keyDigest, constantEqual, enforcePairing, teacherUser, idRe }) {
  if (process.env.FILES_ENABLED !== '1') {
    app.log.info('Dosya modülü (v0.6.0) kapalı. Açmak için server/.env içine FILES_ENABLED=1 ekleyin.');
    return { enabled: false };
  }
  const exists = await pool.query(`SELECT to_regclass('file_transfers') IS NOT NULL AS a, to_regclass('collection_sessions') IS NOT NULL AS b, to_regclass('file_submissions') IS NOT NULL AS c, to_regclass('file_transfer_targets') IS NOT NULL AS d, to_regclass('collection_targets') IS NOT NULL AS e`);
  if (!Object.values(exists.rows[0]).every(Boolean)) {
    app.log.error('Dosya modülü AÇILMADI: v0.6.0 tabloları yok. Önce "node scripts/migrate-0600.mjs" çalıştırın.');
    return { enabled: false };
  }

  // v0.6.1: oturum arşivi (listeden gizler; dosyalar ve teslimler diskte/DB'de AYNEN kalır). Idempotent.
  await pool.query('ALTER TABLE collection_sessions ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ');
  await pool.query('ALTER TABLE file_transfers ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ'); // v0.7: "Geçmişi temizle" arşivi

  // ---------- Yapılandırma ----------
  const here = path.dirname(fileURLToPath(import.meta.url));
  const ROOT = path.resolve(process.env.FILES_DIR || path.join(here, '../Labora'));
  const STAGING = path.join(ROOT, 'Gonderilenler');
  const TMP = path.join(ROOT, 'tmp');
  const COLLECTED = path.join(ROOT, 'ToplananDosyalar');
  for (const d of [STAGING, TMP, COLLECTED]) await fsp.mkdir(d, { recursive: true });
  const MAX_BYTES = int(process.env.FILE_MAX_MB, 100, 1, 4000) * 1024 * 1024;
  const MAX_TARGETS = int(process.env.FILE_MAX_TARGETS, 100, 1, 1000);
  const RETENTION_MS = int(process.env.FILE_RETENTION_HOURS, 24, 1, 24 * 14) * 3600_000;
  const MIN_FREE = int(process.env.FILE_MIN_FREE_MB, 200, 0, 1_000_000) * 1024 * 1024;
  const MAX_SUBMISSIONS_PER_DEVICE = int(process.env.COLLECT_MAX_FILES_PER_DEVICE, 20, 1, 500);
  const ZIP_LIMIT = 3.5 * 1024 ** 3; // klasik ZIP sınırı (4 GB) altında kal
  const ALLOWED = parseAllowed(process.env.FILE_ALLOWED_EXT);
  const uploadSlots = new Semaphore(int(process.env.FILE_MAX_CONCURRENT_UPLOADS, 3, 1, 50));
  const downloadSlots = new Semaphore(int(process.env.FILE_MAX_CONCURRENT_DOWNLOADS, 8, 1, 200));
  const submitSlots = new Semaphore(int(process.env.FILE_MAX_CONCURRENT_SUBMITS, 6, 1, 200));

  // ---------- Yardımcılar ----------
  const send = (deviceId, payload) => {
    const ws = agents.get(deviceId);
    if (!ws || ws.readyState !== WS_OPEN) return false;
    try { ws.send(JSON.stringify(payload)); return true; } catch { return false; }
  };
  const cut = (s, n = 200) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);
  const event = (deviceId, type, detail) => pool.query('INSERT INTO events(device_id,event_type,detail) SELECT id,$2,$3 FROM devices WHERE id=$1', [deviceId, type, JSON.stringify(detail)]).catch(() => {});
  const originOk = (req) => {
    const o = req.headers.origin;
    if (req.headers['sec-fetch-site'] === 'cross-site') return false;
    if (!o) return true;
    try { return new URL(o).host === req.headers.host; } catch { return false; }
  };
  const teacherGuard = async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    await requireAuth(req, reply);
    if (reply.sent) return;
    if (req.method !== 'GET' && !originOk(req)) return reply.code(403).send({ error: 'İstek kaynağı geçersiz' });
  };
  const failBuckets = new Map();
  const tooManyFails = (ip) => { const now = Date.now(); const a = (failBuckets.get(ip) || []).filter(t => now - t < 60_000); failBuckets.set(ip, a); return a.length >= 20; };
  const noteFail = (ip) => { const a = failBuckets.get(ip) || []; a.push(Date.now()); failBuckets.set(ip, a); };

  /** Agent kimliği: WebSocket ile AYNI model (cihaz anahtarı özeti + onay + engel). */
  const agentGuard = async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ip = req.ip;
    if (tooManyFails(ip)) { reply.header('Retry-After', '30'); return reply.code(429).send({ error: 'Çok fazla başarısız deneme' }); }
    const deviceId = req.headers['x-device-id'];
    const key = req.headers['x-agent-key'];
    const deny = () => { noteFail(ip); return reply.code(401).send({ error: 'Yetkisiz' }); };
    if (typeof deviceId !== 'string' || !idRe.test(deviceId) || typeof key !== 'string' || key.length < 20 || key.length > 200) return deny();
    if (enforcePairing) {
      const r = await pool.query(`SELECT c.key_hash,COALESCE(a.approved,FALSE) AS approved,COALESCE(a.blocked,FALSE) AS blocked
        FROM agent_credentials c LEFT JOIN agent_approvals a ON a.device_id=c.device_id WHERE c.device_id=$1`, [deviceId]);
      const row = r.rows[0];
      if (!row || !constantEqual(keyDigest(key), row.key_hash) || row.blocked || !row.approved) return deny();
    } else {
      const r = await pool.query('SELECT 1 FROM devices WHERE id=$1', [deviceId]);
      if (!constantEqual(key, process.env.AGENT_PAIRING_KEY) || !r.rowCount) return deny();
    }
    req.deviceId = deviceId;
  };

  const diskFreeOk = async (need) => {
    try { const s = await fsp.statfs(ROOT); return Number(s.bavail) * Number(s.bsize) - need >= MIN_FREE; } catch { return true; }
  };
  const rmrf = (p) => fsp.rm(p, { recursive: true, force: true }).catch(() => {});
  const transferPayload = (id) => path.join(STAGING, id, 'payload');
  const insideRoot = (base, p) => { const r = path.resolve(p); return r === base || r.startsWith(base + path.sep); };

  const transferView = (t, targets) => ({
    id: t.id, fileName: t.file_name, size: Number(t.size_bytes), sha256: t.sha256, status: t.status, error: t.error,
    createdAt: t.created_at, expiresAt: t.expires_at, createdBy: t.created_by,
    targets: targets.map(x => ({
      deviceId: x.device_id, status: x.status, received: Number(x.received_bytes), attempts: x.attempts, error: x.error,
      savedAs: x.saved_as, online: agents.has(x.device_id), updatedAt: x.updated_at, completedAt: x.completed_at,
    })),
  });
  const pushUpdate = (transferId, deviceId, status, received, size) => notify({ type: 'file.update', transferId, deviceId, status, received, size });

  function announce(t, deviceId) {
    return send(deviceId, { type: 'teacher.fileAvailable', transferId: t.id, fileName: t.file_name, size: Number(t.size_bytes), sha256: t.sha256 });
  }
  async function dispatch(transferId, onlyDevice) {
    const tr = (await pool.query('SELECT * FROM file_transfers WHERE id=$1', [transferId])).rows[0];
    if (!tr || tr.status !== 'ready') return;
    const targets = (await pool.query(`SELECT device_id,status FROM file_transfer_targets WHERE transfer_id=$1 AND status IN ('queued','offline')${onlyDevice ? ' AND device_id=$2' : ''}`, onlyDevice ? [transferId, onlyDevice] : [transferId])).rows;
    for (const t of targets) {
      const delivered = announce(tr, t.device_id);
      const next = delivered ? 'queued' : 'offline'; // çevrimdışıysa Agent bağlanınca kendisi çeker
      const up = await pool.query(`UPDATE file_transfer_targets SET status=$3,updated_at=NOW() WHERE transfer_id=$1 AND device_id=$2 AND status IN ('queued','offline') RETURNING 1`, [transferId, t.device_id, next]);
      if (up.rowCount) pushUpdate(transferId, t.device_id, next, 0, Number(tr.size_bytes)); // eşzamanlı iptal/indirme durumu ezilmez
    }
  }

  // ---------- Başlangıç temizliği ----------
  await pool.query(`UPDATE file_transfer_targets SET status='queued',updated_at=NOW() WHERE status='sending'`); // sunucu yeniden başladı: Agent kaldığı yerden sürdürür
  await pool.query(`UPDATE file_transfers SET status='failed',error='Yükleme sunucu yeniden başlatılırken yarım kaldı' WHERE status='uploading'`);
  await rmrf(TMP); await fsp.mkdir(TMP, { recursive: true });

  const activeUploads = new Map(); // transferId -> istek (eşzamanlı iptal bağlantıyı keser; aynı aktarıma ikinci PUT reddedilir)
  const activeSubmits = new Set(); // sub-<id> geçici dosyaları
  async function sweepOrphans() {
    // 1) Veritabanında karşılığı olmayan / bitmiş aktarımların yükleme klasörleri
    let dirs = []; try { dirs = await fsp.readdir(STAGING); } catch { /* yok */ }
    for (const d of dirs) {
      if (!ID48.test(d)) continue;
      const r = (await pool.query('SELECT status FROM file_transfers WHERE id=$1', [d])).rows[0];
      if (!r || ['cancelled', 'failed', 'expired'].includes(r.status)) await rmrf(path.join(STAGING, d));
    }
    // 2) 1 saatten eski, etkin yüklemeye ait olmayan geçici dosyalar
    let tmps = []; try { tmps = await fsp.readdir(TMP); } catch { /* yok */ }
    for (const n of tmps) {
      const m = /^(up|sub)-([0-9a-f]{48})$/.exec(n);
      if (m && (activeUploads.has(m[2]) || activeSubmits.has(m[2]))) continue;
      try { const st = await fsp.stat(path.join(TMP, n)); if (Date.now() - st.mtimeMs > 3600_000) await rmrf(path.join(TMP, n)); } catch { /* yarış: zaten silindi */ }
    }
  }

  async function cleanup() {
    const exp = await pool.query(`UPDATE file_transfers SET status='expired',error='Süre doldu' WHERE status IN ('ready','uploading') AND expires_at<=NOW() RETURNING id`);
    for (const r of exp.rows) {
      await pool.query(`UPDATE file_transfer_targets SET status='failed',error='Süre doldu',updated_at=NOW() WHERE transfer_id=$1 AND status IN ('queued','sending','offline')`, [r.id]);
      await rmrf(path.join(STAGING, r.id));
    }
    await pool.query(`UPDATE collection_sessions SET status='closed',closed_at=NOW() WHERE status='open' AND expires_at<=NOW()`);
    // Kalıcı olarak bitmiş (iptal/başarısız) aktarımların yükleme kopyasını da sil
    const done = await pool.query(`SELECT id FROM file_transfers WHERE status IN ('cancelled','failed') AND NOT EXISTS (SELECT 1 FROM file_transfer_targets t WHERE t.transfer_id=file_transfers.id AND t.status IN ('queued','sending','offline'))`);
    for (const r of done.rows) await rmrf(path.join(STAGING, r.id));
    await sweepOrphans();
  }
  const timer = setInterval(() => cleanup().catch(e => app.log.warn({ err: e }, 'Dosya temizliği başarısız')), int(process.env.FILE_CLEANUP_INTERVAL_MS, 60_000, 500, 3600_000));
  timer.unref();

  // ---------- Rotalar (kapsüllenmiş eklenti: octet-stream ayrıştırıcısı yalnızca burada geçerli) ----------
  await app.register(async (f) => {
    f.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

    // ======================= ÖĞRETMEN: GÖNDERME =======================
    f.get('/api/files/config', { preHandler: teacherGuard }, async () => ({
      enabled: true, maxBytes: MAX_BYTES, allowedExtensions: [...ALLOWED].sort(), retentionHours: RETENTION_MS / 3600_000,
      maxTargets: MAX_TARGETS, collectedRoot: 'Labora/ToplananDosyalar',
    }));

    const checkTargets = async (deviceIds) => {
      if (!Array.isArray(deviceIds) || deviceIds.length < 1 || deviceIds.length > MAX_TARGETS || new Set(deviceIds).size !== deviceIds.length || !deviceIds.every(id => typeof id === 'string' && idRe.test(id))) return 'Geçersiz cihaz listesi';
      const r = await pool.query('SELECT id FROM devices WHERE id=ANY($1::text[])', [deviceIds]);
      if (r.rowCount !== deviceIds.length) return 'Bilinmeyen cihaz seçildi';
      return null;
    };

    f.post('/api/files/transfers', { preHandler: teacherGuard }, async (req, reply) => {
      const b = req.body || {};
      const name = sanitizeFileName(b.fileName);
      const size = Number(b.size);
      if (typeof b.fileName !== 'string' || !Number.isSafeInteger(size) || size <= 0) return reply.code(400).send({ error: 'Geçersiz dosya bilgisi' });
      if (size > MAX_BYTES) return reply.code(413).send({ error: `Dosya en fazla ${Math.floor(MAX_BYTES / 1048576)} MB olabilir` });
      const bad = checkNameAndMime(name, b.mime, ALLOWED);
      if (bad) return reply.code(415).send({ error: bad });
      const terr = await checkTargets(b.deviceIds);
      if (terr) return reply.code(400).send({ error: terr });
      if (!(await diskFreeOk(size * 2))) return reply.code(507).send({ error: 'Sunucuda yeterli disk alanı yok' });
      const id = newId();
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`INSERT INTO file_transfers(id,file_name,size_bytes,declared_mime,created_by,expires_at) VALUES($1,$2,$3,$4,$5,NOW()+($6||' milliseconds')::interval)`,
          [id, name, size, cut(b.mime, 100) || null, teacherUser, String(RETENTION_MS)]);
        await c.query('INSERT INTO file_transfer_targets(transfer_id,device_id) SELECT $1,unnest($2::text[])', [id, b.deviceIds]);
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      return reply.code(201).send({ transferId: id, fileName: name, uploadPath: `/api/files/transfers/${id}/content` });
    });

    f.put('/api/files/transfers/:id/content', { preHandler: teacherGuard, bodyLimit: MAX_BYTES + 1024 * 1024 }, async (req, reply) => {
      const id = req.params.id;
      if (!ID48.test(id)) return reply.code(404).send({ error: 'Aktarım bulunamadı' });
      const tr = (await pool.query('SELECT * FROM file_transfers WHERE id=$1', [id])).rows[0];
      if (!tr) return reply.code(404).send({ error: 'Aktarım bulunamadı' });
      if (tr.status !== 'uploading') return reply.code(409).send({ error: 'Bu aktarım için yükleme zaten yapıldı veya kapatıldı' });
      const size = Number(tr.size_bytes);
      if (Number(req.headers['content-length']) !== size) return reply.code(400).send({ error: 'Content-Length bildirilen dosya boyutuyla aynı olmalı' });
      if (activeUploads.has(id)) return reply.code(409).send({ error: 'Bu aktarım için yükleme zaten sürüyor' });
      if (!uploadSlots.tryAcquire()) { reply.header('Retry-After', '5'); return reply.code(503).send({ error: 'Sunucu başka yüklemelerle meşgul, birazdan tekrar deneyin' }); }
      activeUploads.set(id, req.raw);
      const tmp = path.join(TMP, `up-${id}`);
      const fail = async (code, msg, status = 'failed') => {
        await rmrf(tmp);
        await pool.query(`UPDATE file_transfers SET status=$2,error=$3 WHERE id=$1 AND status='uploading'`, [id, status, msg]);
        await pool.query(`UPDATE file_transfer_targets SET status='failed',error=$2,updated_at=NOW() WHERE transfer_id=$1 AND status IN ('queued','sending','offline')`, [id, msg]);
        return reply.code(code).send({ error: msg });
      };
      try {
        const insp = new Inspector(size);
        try { await pipeline(req.body, insp, fs.createWriteStream(tmp, { flags: 'wx' })); }
        catch (e) {
          if (e.code === 'TOO_LARGE') return await fail(413, 'Dosya bildirilen boyuttan büyük');
          return await fail(400, 'Yükleme kesildi');
        }
        if (insp.bytes !== size) return await fail(400, 'Dosya eksik yüklendi');
        const sniff = sniffContent(tr.file_name, insp.head);
        if (sniff) return await fail(415, sniff);
        const digest = insp.digest();
        await fsp.mkdir(path.join(STAGING, id), { recursive: true });
        try { await fsp.rename(tmp, transferPayload(id)); }
        catch { await rmrf(path.join(STAGING, id)); return reply.code(409).send({ error: 'Aktarım yükleme sırasında iptal edildi' }); }
        const up = await pool.query(`UPDATE file_transfers SET status='ready',sha256=$2,uploaded_at=NOW() WHERE id=$1 AND status='uploading' RETURNING id`, [id, digest]);
        if (!up.rowCount) { await rmrf(path.join(STAGING, id)); return reply.code(409).send({ error: 'Aktarım yükleme sırasında iptal edildi' }); }
        await dispatch(id);
        return { ok: true, transferId: id, sha256: digest };
      } finally { activeUploads.delete(id); uploadSlots.release(); }
    });

    f.get('/api/files/transfers', { preHandler: teacherGuard }, async (req) => {
      const limit = int(req.query?.limit, 50, 1, 200);
      const ts = (await pool.query('SELECT * FROM file_transfers WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT $1', [limit])).rows;
      if (!ts.length) return { transfers: [] };
      const tg = (await pool.query('SELECT * FROM file_transfer_targets WHERE transfer_id=ANY($1::text[]) ORDER BY device_id', [ts.map(t => t.id)])).rows;
      return { transfers: ts.map(t => transferView(t, tg.filter(x => x.transfer_id === t.id))) };
    });

    f.post('/api/files/transfers/:id/cancel', { preHandler: teacherGuard }, async (req, reply) => {
      const id = req.params.id; const dev = req.body?.deviceId;
      if (!ID48.test(id) || (dev !== undefined && (typeof dev !== 'string' || !idRe.test(dev)))) return reply.code(400).send({ error: 'Geçersiz istek' });
      const tr = (await pool.query('SELECT * FROM file_transfers WHERE id=$1', [id])).rows[0];
      if (!tr) return reply.code(404).send({ error: 'Aktarım bulunamadı' });
      const r = await pool.query(`UPDATE file_transfer_targets SET status='cancelled',error=NULL,updated_at=NOW() WHERE transfer_id=$1 AND status IN ('queued','sending','offline')${dev ? ' AND device_id=$2' : ''} RETURNING device_id`, dev ? [id, dev] : [id]);
      for (const row of r.rows) { send(row.device_id, { type: 'teacher.fileCancel', transferId: id }); pushUpdate(id, row.device_id, 'cancelled', 0, Number(tr.size_bytes)); }
      if (tr.status === 'uploading' && !dev) {
        await pool.query(`UPDATE file_transfers SET status='cancelled',error='İptal edildi' WHERE id=$1 AND status='uploading'`, [id]);
        try { activeUploads.get(id)?.destroy(); } catch { /* bağlantı zaten kapalı */ }
        await rmrf(path.join(TMP, `up-${id}`));
      } else if (tr.status === 'ready') {
        // Tüm hedefler iptalse aktarım bitmiştir: yükleme kopyasını bekletme
        const fin = await pool.query(`UPDATE file_transfers SET status='cancelled',error='İptal edildi' WHERE id=$1 AND status='ready' AND NOT EXISTS (SELECT 1 FROM file_transfer_targets WHERE transfer_id=$1 AND status<>'cancelled') RETURNING id`, [id]);
        if (fin.rowCount) await rmrf(path.join(STAGING, id));
      }
      return { ok: true, cancelled: r.rows.map(x => x.device_id) };
    });

    f.post('/api/files/transfers/:id/retry', { preHandler: teacherGuard }, async (req, reply) => {
      const id = req.params.id; const dev = req.body?.deviceId;
      if (!ID48.test(id) || (dev !== undefined && (typeof dev !== 'string' || !idRe.test(dev)))) return reply.code(400).send({ error: 'Geçersiz istek' });
      const tr = (await pool.query('SELECT * FROM file_transfers WHERE id=$1', [id])).rows[0];
      if (!tr) return reply.code(404).send({ error: 'Aktarım bulunamadı' });
      if (tr.status !== 'ready') return reply.code(409).send({ error: 'Bu aktarım artık yeniden denenemez (süresi dolmuş, iptal edilmiş veya yükleme tamamlanmamış). Dosyayı yeniden gönderin.' });
      const r = await pool.query(`UPDATE file_transfer_targets SET status='queued',error=NULL,received_bytes=0,updated_at=NOW() WHERE transfer_id=$1 AND status IN ('failed','cancelled','offline')${dev ? ' AND device_id=$2' : ''} RETURNING device_id`, dev ? [id, dev] : [id]);
      await dispatch(id, dev);
      return { ok: true, retried: r.rows.map(x => x.device_id) };
    });

    // ======================= AGENT: İNDİRME =======================
    f.get('/api/agent/files/pending', { preHandler: agentGuard }, async (req) => {
      const d = req.deviceId; const now = new Date();
      const tr = await pool.query(`SELECT t.id,t.file_name,t.size_bytes,t.sha256 FROM file_transfers t JOIN file_transfer_targets g ON g.transfer_id=t.id
        WHERE g.device_id=$1 AND g.status IN ('queued','sending','offline') AND t.status='ready' AND t.expires_at>$2 ORDER BY t.created_at`, [d, now]);
      const co = await pool.query(`SELECT s.id,s.title,s.note,s.max_bytes,s.expires_at FROM collection_sessions s JOIN collection_targets g ON g.session_id=s.id
        WHERE g.device_id=$1 AND s.status='open' AND s.expires_at>$2 ORDER BY s.created_at`, [d, now]);
      return {
        transfers: tr.rows.map(r => ({ transferId: r.id, fileName: r.file_name, size: Number(r.size_bytes), sha256: r.sha256 })),
        collections: co.rows.map(r => ({ sessionId: r.id, title: r.title, note: r.note, maxBytes: Number(r.max_bytes), expiresAt: r.expires_at, allowedExtensions: [...ALLOWED].sort() })),
      };
    });

    const loadTarget = async (id, deviceId) => {
      if (!ID48.test(id)) return null;
      const r = await pool.query(`SELECT t.*,g.status AS tstatus FROM file_transfers t JOIN file_transfer_targets g ON g.transfer_id=t.id WHERE t.id=$1 AND g.device_id=$2`, [id, deviceId]);
      return r.rows[0] || null; // başka cihazın aktarımı için de aynı yanıt: "yok"
    };

    f.get('/api/agent/files/:id/content', { preHandler: agentGuard }, async (req, reply) => {
      const t = await loadTarget(req.params.id, req.deviceId);
      if (!t) return reply.code(404).send({ error: 'Aktarım bulunamadı' });
      if (t.status !== 'ready' || new Date(t.expires_at) <= new Date()) return reply.code(410).send({ error: 'Aktarım artık geçerli değil' });
      if (t.tstatus === 'cancelled') return reply.code(410).send({ error: 'Aktarım iptal edildi' });
      if (t.tstatus === 'completed') return reply.code(409).send({ error: 'Bu cihaz için aktarım zaten tamamlandı' });
      if (t.tstatus === 'failed') return reply.code(409).send({ error: 'Aktarım başarısız olarak işaretli; öğretmen panelinden yeniden denenmeli' });
      const size = Number(t.size_bytes);
      let start = 0;
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d+)-$/.exec(range);
        if (!m || Number(m[1]) >= size) return reply.code(416).header('Content-Range', `bytes */${size}`).send({ error: 'Geçersiz aralık' });
        start = Number(m[1]);
      }
      if (!downloadSlots.tryAcquire()) { reply.header('Retry-After', '5'); return reply.code(503).send({ error: 'Sunucu meşgul, birazdan tekrar denenecek' }); }
      let stream;
      try {
        stream = fs.createReadStream(transferPayload(t.id), { start });
        await new Promise((res, rej) => { stream.once('open', res); stream.once('error', rej); });
      } catch { downloadSlots.release(); return reply.code(410).send({ error: 'Dosya sunucuda bulunamadı' }); }
      let released = false;
      const release = () => { if (!released) { released = true; downloadSlots.release(); } };
      reply.raw.once('close', release); stream.once('close', release);
      const claim = await pool.query(`UPDATE file_transfer_targets SET status='sending',attempts=attempts+CASE WHEN $3=0 THEN 1 ELSE 0 END,updated_at=NOW() WHERE transfer_id=$1 AND device_id=$2 AND status IN ('queued','offline','sending') RETURNING 1`, [t.id, req.deviceId, start]);
      if (!claim.rowCount) { stream.destroy(); return reply.code(410).send({ error: 'Aktarım bu sırada iptal edildi' }); } // eşzamanlı iptal
      pushUpdate(t.id, req.deviceId, 'sending', start, size);
      reply.header('Accept-Ranges', 'bytes').header('Content-Type', 'application/octet-stream').header('X-Content-Type-Options', 'nosniff')
        .header('X-File-Sha256', t.sha256).header('Content-Length', String(size - start));
      if (start > 0) reply.code(206).header('Content-Range', `bytes ${start}-${size - 1}/${size}`);
      return reply.send(stream);
    });

    f.post('/api/agent/files/:id/progress', { preHandler: agentGuard }, async (req, reply) => {
      const t = await loadTarget(req.params.id, req.deviceId);
      if (!t) return reply.code(404).send({ error: 'Aktarım bulunamadı' });
      const rec = Number(req.body?.received);
      if (!Number.isSafeInteger(rec) || rec < 0 || rec > Number(t.size_bytes)) return reply.code(400).send({ error: 'Geçersiz ilerleme' });
      if (t.tstatus === 'cancelled' || t.status !== 'ready') return { ok: true, cancel: true };
      await pool.query(`UPDATE file_transfer_targets SET received_bytes=$3,updated_at=NOW() WHERE transfer_id=$1 AND device_id=$2 AND status='sending'`, [t.id, req.deviceId, rec]);
      pushUpdate(t.id, req.deviceId, 'sending', rec, Number(t.size_bytes));
      return { ok: true, cancel: false };
    });

    f.post('/api/agent/files/:id/result', { preHandler: agentGuard }, async (req, reply) => {
      const t = await loadTarget(req.params.id, req.deviceId);
      if (!t) return reply.code(404).send({ error: 'Aktarım bulunamadı' });
      const b = req.body || {};
      if (typeof b.ok !== 'boolean') return reply.code(400).send({ error: 'Geçersiz sonuç' });
      if (t.tstatus === 'cancelled') return { ok: true, cancel: true };
      if (b.ok) {
        // "Tamamlandı" yalnızca Agent'ın kendi hesapladığı SHA-256 sunucudakiyle eşleşirse yazılır.
        if (typeof b.sha256 !== 'string' || b.sha256.toLowerCase() !== t.sha256) {
          await pool.query(`UPDATE file_transfer_targets SET status='failed',error='Doğrulama uyuşmadı',updated_at=NOW() WHERE transfer_id=$1 AND device_id=$2 AND status IN ('queued','sending','offline')`, [t.id, req.deviceId]);
          pushUpdate(t.id, req.deviceId, 'failed', 0, Number(t.size_bytes));
          return reply.code(422).send({ error: 'SHA-256 uyuşmadı' });
        }
        await pool.query(`UPDATE file_transfer_targets SET status='completed',received_bytes=$3,saved_as=$4,error=NULL,updated_at=NOW(),completed_at=NOW() WHERE transfer_id=$1 AND device_id=$2`, [t.id, req.deviceId, Number(t.size_bytes), cut(sanitizeFileName(b.savedAs), 150)]);
        pushUpdate(t.id, req.deviceId, 'completed', Number(t.size_bytes), Number(t.size_bytes));
        event(req.deviceId, 'file.received', { transferId: t.id, name: t.file_name, size: Number(t.size_bytes) });
      } else {
        await pool.query(`UPDATE file_transfer_targets SET status='failed',error=$3,updated_at=NOW() WHERE transfer_id=$1 AND device_id=$2 AND status IN ('queued','sending','offline')`, [t.id, req.deviceId, cut(b.error, 200) || 'Bilinmeyen hata']);
        pushUpdate(t.id, req.deviceId, 'failed', 0, Number(t.size_bytes));
      }
      return { ok: true };
    });

    // ======================= TOPLAMA =======================
    f.post('/api/files/collections', { preHandler: teacherGuard }, async (req, reply) => {
      const b = req.body || {};
      const title = typeof b.title === 'string' ? b.title.trim() : '';
      if (!title || title.length > 100 || /[\u0000-\u001f]/.test(title)) return reply.code(400).send({ error: 'Oturum adı 1-100 karakter olmalı' });
      const note = typeof b.note === 'string' ? cut(b.note.trim(), 300) : '';
      const minutes = int(b.minutes, 60, 1, 24 * 60);
      const maxBytes = Math.min(MAX_BYTES, int(b.maxMB, Math.floor(MAX_BYTES / 1048576), 1, 4000) * 1048576);
      const terr = await checkTargets(b.deviceIds);
      if (terr) return reply.code(400).send({ error: terr });
      const id = newId();
      const base = sanitizeFolderName(title);
      let folder = base;
      for (let i = 2; i < 500; i++) {
        const used = await pool.query('SELECT 1 FROM collection_sessions WHERE lower(folder)=lower($1)', [folder]);
        if (!used.rowCount && !fs.existsSync(path.join(COLLECTED, folder))) break;
        folder = `${base}_${i}`;
      }
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`INSERT INTO collection_sessions(id,title,note,folder,max_bytes,created_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,NOW()+($7||' minutes')::interval)`, [id, title, note || null, folder, maxBytes, teacherUser, String(minutes)]);
        await c.query('INSERT INTO collection_targets(session_id,device_id) SELECT $1,unnest($2::text[])', [id, b.deviceIds]);
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      await fsp.mkdir(path.join(COLLECTED, folder), { recursive: true });
      const s = (await pool.query('SELECT * FROM collection_sessions WHERE id=$1', [id])).rows[0];
      let notified = 0;
      for (const d of b.deviceIds) if (send(d, collectionOpenMsg(s))) notified++;
      return reply.code(201).send({ sessionId: id, folder, notified, offline: b.deviceIds.length - notified });
    });
    const collectionOpenMsg = (s) => ({ type: 'teacher.collectionOpen', sessionId: s.id, title: s.title, note: s.note, maxBytes: Number(s.max_bytes), expiresAt: s.expires_at });

    const sessionView = (s, targets, subs) => ({
      id: s.id, title: s.title, note: s.note, folder: s.folder, status: s.status === 'open' && new Date(s.expires_at) <= new Date() ? 'closed' : s.status,
      maxBytes: Number(s.max_bytes), createdAt: s.created_at, expiresAt: s.expires_at, closedAt: s.closed_at, archived: !!s.archived_at,
      targets: targets.map(t => {
        const mine = subs.filter(x => x.device_id === t.device_id);
        return { deviceId: t.device_id, online: agents.has(t.device_id), submitted: mine.length > 0, submissionCount: mine.length, lastSubmittedAt: mine.length ? mine[mine.length - 1].created_at : null };
      }),
      submissions: subs.map(x => ({ id: x.id, deviceId: x.device_id, fileName: x.original_name, storedAs: path.basename(x.stored_path), size: Number(x.size_bytes), sha256: x.sha256, createdAt: x.created_at })),
    });

    f.get('/api/files/collections', { preHandler: teacherGuard }, async (req) => {
      const wantArchived = req.query?.archived === '1';
      const ss = (await pool.query(`SELECT * FROM collection_sessions WHERE (archived_at IS NOT NULL)=$2 ORDER BY created_at DESC LIMIT $1`, [int(req.query?.limit, 50, 1, 200), wantArchived])).rows;
      if (!ss.length) return { sessions: [] };
      const ids = ss.map(s => s.id);
      const tg = (await pool.query('SELECT * FROM collection_targets WHERE session_id=ANY($1::text[]) ORDER BY device_id', [ids])).rows;
      const sb = (await pool.query('SELECT * FROM file_submissions WHERE session_id=ANY($1::text[]) ORDER BY created_at', [ids])).rows;
      return { sessions: ss.map(s => sessionView(s, tg.filter(x => x.session_id === s.id), sb.filter(x => x.session_id === s.id))) };
    });

    // Kapalı (veya süresi dolmuş) oturumu listeden kaldırır/geri getirir. Hiçbir dosya veya teslim silinmez.
    f.post('/api/files/collections/:id/archive', { preHandler: teacherGuard }, async (req, reply) => {
      if (!ID48.test(req.params.id)) return reply.code(404).send({ error: 'Oturum bulunamadı' });
      const archive = req.body?.archived !== false;
      const r = archive
        ? await pool.query(`UPDATE collection_sessions SET archived_at=NOW() WHERE id=$1 AND archived_at IS NULL AND (status='closed' OR expires_at<=NOW()) RETURNING id`, [req.params.id])
        : await pool.query(`UPDATE collection_sessions SET archived_at=NULL WHERE id=$1 AND archived_at IS NOT NULL RETURNING id`, [req.params.id]);
      if (!r.rowCount) {
        const ex = await pool.query('SELECT status FROM collection_sessions WHERE id=$1', [req.params.id]);
        if (!ex.rowCount) return reply.code(404).send({ error: 'Oturum bulunamadı' });
        return reply.code(409).send({ error: archive ? 'Açık oturum arşivlenemez; önce oturumu kapatın.' : 'Oturum zaten arşivde değil.' });
      }
      return { ok: true, archived: archive };
    });

    f.post('/api/files/collections/:id/close', { preHandler: teacherGuard }, async (req, reply) => {
      if (!ID48.test(req.params.id)) return reply.code(404).send({ error: 'Oturum bulunamadı' });
      const r = await pool.query(`UPDATE collection_sessions SET status='closed',closed_at=NOW() WHERE id=$1 AND status='open' RETURNING id`, [req.params.id]);
      if (!r.rowCount) return reply.code(404).send({ error: 'Açık oturum bulunamadı' });
      const tg = (await pool.query('SELECT device_id FROM collection_targets WHERE session_id=$1', [req.params.id])).rows;
      for (const t of tg) send(t.device_id, { type: 'teacher.collectionClose', sessionId: req.params.id });
      return { ok: true };
    });

    const loadSession = async (id) => (ID48.test(id) ? (await pool.query('SELECT * FROM collection_sessions WHERE id=$1', [id])).rows[0] : null);

    f.get('/api/files/collections/:id/zip', { preHandler: teacherGuard }, async (req, reply) => {
      const s = await loadSession(req.params.id);
      if (!s) return reply.code(404).send({ error: 'Oturum bulunamadı' });
      const subs = (await pool.query('SELECT * FROM file_submissions WHERE session_id=$1 ORDER BY device_id,created_at', [s.id])).rows;
      if (!subs.length) return reply.code(404).send({ error: 'Bu oturumda henüz teslim edilen dosya yok' });
      const total = subs.reduce((a, x) => a + Number(x.size_bytes), 0);
      if (total > ZIP_LIMIT) return reply.code(413).send({ error: 'Toplam boyut tek ZIP için çok büyük; dosyaları tek tek indirin' });
      const base = path.join(COLLECTED);
      const entries = [];
      for (const x of subs) {
        const p = path.join(base, x.stored_path);
        if (!insideRoot(base, p) || !fs.existsSync(p)) continue;
        entries.push({ name: `${x.device_id}/${path.basename(x.stored_path)}`, path: p, mtime: new Date(x.created_at) });
      }
      reply.hijack();
      const out = reply.raw;
      out.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${s.folder}.zip"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      try { await writeZip(entries, out); } catch (e) { app.log.warn({ err: e }, 'ZIP yazılamadı'); out.destroy(); }
    });

    f.get('/api/files/submissions/:id/download', { preHandler: teacherGuard }, async (req, reply) => {
      const r = ID48.test(req.params.id) ? (await pool.query('SELECT * FROM file_submissions WHERE id=$1', [req.params.id])).rows[0] : null;
      if (!r) return reply.code(404).send({ error: 'Teslim bulunamadı' });
      const p = path.join(COLLECTED, r.stored_path);
      if (!insideRoot(COLLECTED, p) || !fs.existsSync(p)) return reply.code(404).send({ error: 'Dosya diskte bulunamadı' });
      const nm = path.basename(r.stored_path);
      return reply.header('Content-Type', 'application/octet-stream').header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', `attachment; filename="${nm.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(nm)}`).send(fs.createReadStream(p));
    });

    // ======================= AGENT: TESLİM =======================
    f.put('/api/agent/collections/:id/submit', { preHandler: agentGuard, bodyLimit: MAX_BYTES + 1024 * 1024 }, async (req, reply) => {
      const s = await loadSession(req.params.id);
      const d = req.deviceId;
      if (!s) return reply.code(404).send({ error: 'Oturum bulunamadı' });
      const mem = await pool.query('SELECT 1 FROM collection_targets WHERE session_id=$1 AND device_id=$2', [s.id, d]);
      if (!mem.rowCount) return reply.code(404).send({ error: 'Oturum bulunamadı' }); // üye olmayana varlığı ifşa edilmez
      if (s.status !== 'open' || new Date(s.expires_at) <= new Date()) return reply.code(410).send({ error: 'Toplama oturumu kapandı' });
      const count = (await pool.query('SELECT count(*)::int AS n FROM file_submissions WHERE session_id=$1 AND device_id=$2', [s.id, d])).rows[0].n;
      if (count >= MAX_SUBMISSIONS_PER_DEVICE) return reply.code(429).send({ error: 'Bu oturum için teslim sınırına ulaşıldı' });
      let raw; try { raw = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch { raw = ''; }
      const name = sanitizeFileName(raw);
      const mime = String(req.headers['x-file-mime'] || '');
      const bad = checkNameAndMime(name, mime, ALLOWED);
      if (bad) return reply.code(415).send({ error: bad });
      const declared = Number(req.headers['content-length']);
      const limit = Math.min(Number(s.max_bytes), MAX_BYTES);
      if (!Number.isSafeInteger(declared) || declared <= 0) return reply.code(411).send({ error: 'Content-Length gerekli' });
      if (declared > limit) return reply.code(413).send({ error: `Dosya en fazla ${Math.floor(limit / 1048576)} MB olabilir` });
      if (!(await diskFreeOk(declared))) return reply.code(507).send({ error: 'Sunucuda yeterli disk alanı yok' });
      if (!submitSlots.tryAcquire()) { reply.header('Retry-After', '5'); return reply.code(503).send({ error: 'Sunucu meşgul, birazdan tekrar denenecek' }); }
      const subId = newId();
      const tmp = path.join(TMP, `sub-${subId}`);
      activeSubmits.add(subId);
      let placed = null; // son konuma taşınmış ama veritabanına yazılamamış dosya (hata olursa silinir)
      try {
        const insp = new Inspector(limit);
        try { await pipeline(req.body, insp, fs.createWriteStream(tmp, { flags: 'wx' })); }
        catch (e) { await rmrf(tmp); return reply.code(e.code === 'TOO_LARGE' ? 413 : 400).send({ error: e.code === 'TOO_LARGE' ? 'Dosya çok büyük' : 'Yükleme kesildi' }); }
        if (insp.bytes !== declared) { await rmrf(tmp); return reply.code(400).send({ error: 'Dosya eksik yüklendi' }); }
        const sniff = sniffContent(name, insp.head);
        if (sniff) { await rmrf(tmp); return reply.code(415).send({ error: sniff }); }
        const digest = insp.digest();
        const claimed = String(req.headers['x-file-sha256'] || '').toLowerCase();
        if (claimed && claimed !== digest) { await rmrf(tmp); return reply.code(422).send({ error: 'SHA-256 uyuşmadı (dosya aktarımda bozulmuş)' }); }
        // Hedef: ToplananDosyalar/<oturum>/<cihaz>/<ad>. Eski teslim ASLA ezilmez: çakışırsa _2, _3 ...
        const dir = path.join(COLLECTED, s.folder, sanitizeFolderName(d, 'cihaz'));
        if (!insideRoot(COLLECTED, dir)) { await rmrf(tmp); return reply.code(400).send({ error: 'Geçersiz hedef' }); }
        await fsp.mkdir(dir, { recursive: true });
        const ext = extOf(name); const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
        let finalName = name, fh;
        for (let i = 1; i < 1000; i++) {
          finalName = i === 1 ? name : `${stem}_${i}${ext ? '.' + ext : ''}`;
          try { fh = await fsp.open(path.join(dir, finalName), 'wx'); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
        }
        if (!fh) { await rmrf(tmp); return reply.code(409).send({ error: 'Benzersiz ad üretilemedi' }); }
        await fh.close();
        const finalPath = path.join(dir, finalName);
        await fsp.rename(tmp, finalPath);
        placed = finalPath;
        const rel = path.relative(COLLECTED, finalPath);
        // Yükleme sürerken oturum kapanmış / sınır dolmuş olabilir: kayıt anında, cihaz bazlı kilit altında yeniden doğrula.
        const c = await pool.connect();
        let verdict = null;
        try {
          await c.query('BEGIN');
          await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sub:${s.id}:${d}`]);
          const cur = (await c.query('SELECT status,expires_at FROM collection_sessions WHERE id=$1', [s.id])).rows[0];
          const n = (await c.query('SELECT count(*)::int AS n FROM file_submissions WHERE session_id=$1 AND device_id=$2', [s.id, d])).rows[0].n;
          if (!cur || cur.status !== 'open' || new Date(cur.expires_at) <= new Date()) verdict = [410, 'Toplama oturumu yükleme sırasında kapandı'];
          else if (n >= MAX_SUBMISSIONS_PER_DEVICE) verdict = [429, 'Bu oturum için teslim sınırına ulaşıldı'];
          else await c.query('INSERT INTO file_submissions(id,session_id,device_id,original_name,stored_path,size_bytes,sha256) VALUES($1,$2,$3,$4,$5,$6,$7)', [subId, s.id, d, name, rel, insp.bytes, digest]);
          await c.query(verdict ? 'ROLLBACK' : 'COMMIT');
        } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
        if (verdict) { await rmrf(finalPath); placed = null; return reply.code(verdict[0]).send({ error: verdict[1] }); }
        placed = null;
        event(d, 'file.submitted', { sessionId: s.id, name, size: insp.bytes });
        notify({ type: 'file.submission', sessionId: s.id, deviceId: d });
        return reply.code(201).send({ ok: true, submissionId: subId, savedAs: finalName, sha256: digest });
      } catch (e) { if (placed) await rmrf(placed); throw e; }
      finally { activeSubmits.delete(subId); submitSlots.release(); await rmrf(tmp); }
    });
  });

  app.log.info({ root: ROOT, maxMB: MAX_BYTES / 1048576 }, 'Dosya modülü (v0.6.0) etkin');
  return { enabled: true, root: ROOT, cleanup };
}
