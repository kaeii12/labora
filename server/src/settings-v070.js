// Labora v0.7 — Ayarlar: öğretmen şifresini panelden değiştir, genel eşleştirme anahtarını yenile.
// Değerler veritabanında (app_settings) saklanır ve .env değerinin ÜSTÜNE geçer; .env dosyasını elle düzenlemek gerekmez.
// Şifre scrypt ile tuzlanıp özetlenir (düz metin saklanmaz). Şifre unutulursa: node --env-file=.env scripts/reset-teacher-password.mjs
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
export const PW_MIN = 8, PW_MAX = 128;

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const h = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}
export async function checkPassword(pw, stored) {
  const m = /^scrypt\$([0-9a-f]{32})\$([0-9a-f]{128})$/.exec(stored || '');
  if (!m || typeof pw !== 'string' || pw.length > 1024) return false;
  const h = await scrypt(pw, Buffer.from(m[1], 'hex'), 64);
  return timingSafeEqual(h, Buffer.from(m[2], 'hex'));
}

export async function registerSettings({ app, pool, requireAuth, sessions, cookies, auth, enforcePairing }) {
  await pool.query(`CREATE TABLE IF NOT EXISTS app_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  const get = async (k) => (await pool.query('SELECT value FROM app_settings WHERE key=$1', [k])).rows[0]?.value || null;
  const put = (k, v) => pool.query(`INSERT INTO app_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()`, [k, v]);
  const guard = { preHandler: requireAuth };
  const audit = (type) => pool.query('INSERT INTO events(device_id,event_type,detail) VALUES(NULL,$1,$2)', [type, '{}']).catch(() => {});

  // Başlangıç: panelden değiştirilmiş değerler .env'nin yerine geçer.
  let pwHash = await get('teacher_password_hash');
  const dbKey = await get('agent_pairing_key');
  if (dbKey) process.env.AGENT_PAIRING_KEY = dbKey;
  if (pwHash) auth.verify = async (pw) => checkPassword(pw, pwHash);

  app.get('/api/settings', guard, async () => ({
    passwordSource: pwHash ? 'panel' : 'env',
    pairingKeySource: (await get('agent_pairing_key')) ? 'panel' : 'env',
    pairingEnforced: !!enforcePairing,
    passwordMin: PW_MIN,
  }));

  app.post('/api/settings/password', guard, async (req, reply) => {
    const { current, next } = req.body || {};
    if (typeof current !== 'string' || typeof next !== 'string') return reply.code(400).send({ error: 'Mevcut ve yeni şifre gerekli.' });
    if (!(await auth.verify(current))) return reply.code(403).send({ error: 'Mevcut şifre yanlış.' });
    if (next.length < PW_MIN) return reply.code(400).send({ error: `Yeni şifre en az ${PW_MIN} karakter olmalı.` });
    if (next.length > PW_MAX) return reply.code(400).send({ error: `Yeni şifre en fazla ${PW_MAX} karakter olabilir.` });
    if (next === current) return reply.code(400).send({ error: 'Yeni şifre eskisiyle aynı olamaz.' });
    if (next.trim() !== next) return reply.code(400).send({ error: 'Şifre boşlukla başlayıp bitemez.' });
    pwHash = await hashPassword(next);
    await put('teacher_password_hash', pwHash);
    auth.verify = async (pw) => checkPassword(pw, pwHash);
    // Bu oturum açık kalır; diğer tüm öğretmen oturumları kapanır.
    const mine = cookies(req.headers.cookie).sid;
    let closed = 0; for (const sid of [...sessions.keys()]) if (sid !== mine) { sessions.delete(sid); closed++; }
    await audit('settings.password');
    return { ok: true, closedSessions: closed };
  });

  app.post('/api/settings/pairing-key/rotate', guard, async (req, reply) => {
    const { current } = req.body || {};
    if (typeof current !== 'string' || !(await auth.verify(current))) return reply.code(403).send({ error: 'Şifre yanlış.' });
    const key = randomBytes(24).toString('hex'); // 48 karakter
    await put('agent_pairing_key', key);
    process.env.AGENT_PAIRING_KEY = key;
    await audit('settings.pairingKey');
    reply.header('Cache-Control', 'no-store');
    return { ok: true, key, pairingEnforced: !!enforcePairing };
  });
}
