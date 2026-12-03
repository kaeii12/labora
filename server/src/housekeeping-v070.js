// Labora v0.7 — "Geçmişi temizle": gönderilen dosyalar, toplanan ödevler, anketler, USB olayları ve ders kayıtları için
// toplu ARŞİVLE (listeden gizler, geri alınabilir) / GERİ GETİR / KALICI SİL. Açık/devam eden kayıtlara asla dokunulmaz.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fsp = fs.promises;
const ID48 = /^[0-9a-f]{48}$/;
const SCOPES = ['transfers', 'collections', 'polls', 'usb', 'lessons'];

// Her kapsam: tablo, tarih sütunu, "silinebilir/arşivlenebilir" koşulu (açık/devam eden olanlar HARİÇ).
const DEF = {
  transfers: {
    table: 'file_transfers', alias: 't', date: 't.created_at',
    eligible: `t.status <> 'uploading' AND NOT (t.status='ready' AND EXISTS(SELECT 1 FROM file_transfer_targets g WHERE g.transfer_id=t.id AND g.status IN ('queued','sending','offline')))`,
    bytes: `COALESCE(SUM(t.size_bytes),0)`,
  },
  collections: {
    table: 'collection_sessions', alias: 's', date: 's.created_at',
    eligible: `(s.status='closed' OR s.expires_at<=NOW())`,
    bytes: `COALESCE(SUM((SELECT COALESCE(SUM(f.size_bytes),0) FROM file_submissions f WHERE f.session_id=s.id)),0)`,
  },
  polls: { table: 'polls', alias: 'p', date: 'p.created_at', eligible: `p.closed_at IS NOT NULL`, bytes: `COALESCE(SUM(octet_length(p.image)),0)` },
  usb: { table: 'events', alias: 'e', date: 'e.created_at', eligible: `e.event_type IN ('usb.inserted','usb.removed')`, bytes: `0`, scope: `e.event_type IN ('usb.inserted','usb.removed')`, sidecar: true }, // arşiv: events_archive tablosu
  lessons: { table: 'lessons', alias: 'l', date: 'l.started_at', eligible: `l.ended_at IS NOT NULL`, bytes: `0` },
};

/** olderThan: 'all' | '30d' | 'today' → kesme zamanı (null = hepsi). */
export function cutoffFor(olderThan, now = new Date()) {
  if (olderThan === 'all' || olderThan === undefined) return null;
  if (olderThan === '30d') return new Date(now.getTime() - 30 * 86400_000);
  if (olderThan === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  return undefined; // geçersiz
}

export async function registerHousekeeping({ app, pool, requireAuth }) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // files-v060.js ile AYNI kök hesabı (FILES_DIR ya da ../Labora).
  const ROOT = path.resolve(process.env.FILES_DIR || path.join(here, '../Labora'));
  const STAGING = path.join(ROOT, 'Gonderilenler');
  const COLLECTED = path.join(ROOT, 'ToplananDosyalar');
  const guard = { preHandler: requireAuth };

  const have = async () => {
    const r = (await pool.query(`SELECT to_regclass('file_transfers') IS NOT NULL AS a, to_regclass('collection_sessions') IS NOT NULL AS b, to_regclass('file_submissions') IS NOT NULL AS c, to_regclass('file_transfer_targets') IS NOT NULL AS d, to_regclass('polls') IS NOT NULL AS e, to_regclass('lessons') IS NOT NULL AS f`)).rows[0];
    const u = (await pool.query(`SELECT to_regclass('events_archive') IS NOT NULL AS u`)).rows[0].u;
    return { transfers: r.a && r.d, collections: r.b && r.c, polls: r.e, usb: u, lessons: r.f };
  };
  const safeRm = async (root, name) => {
    const target = path.resolve(root, name);
    if (!target.startsWith(path.resolve(root) + path.sep)) return;
    await fsp.rm(target, { recursive: true, force: true }).catch(() => {});
  };
  const archivedHas = async (table) => (await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name='archived_at'`, [table])).rowCount > 0;

  function parse(body) {
    const b = body || {};
    const scopes = Array.isArray(b.scopes) ? [...new Set(b.scopes)] : null;
    if (!scopes || !scopes.length || !scopes.every(s => SCOPES.includes(s))) return { error: 'Temizlenecek bölümleri seçin.' };
    const cutoff = cutoffFor(b.olderThan);
    if (cutoff === undefined) return { error: 'Tarih filtresi geçersiz.' };
    return { scopes, cutoff };
  }
  const isArch = (d) => d.sidecar ? `EXISTS(SELECT 1 FROM events_archive x WHERE x.event_id=${d.alias}.id)` : `${d.alias}.archived_at IS NOT NULL`;
  const where = (d, extra, cutoff) => `${d.scope ? `${d.scope} AND ` : ''}${extra ? `(${extra}) AND ` : ''}($1::timestamptz IS NULL OR ${d.date} < $1)`;

  async function preview(scopes, cutoff, avail) {
    const out = {};
    for (const sc of scopes) {
      if (!avail[sc]) { out[sc] = { available: false }; continue; }
      const d = DEF[sc], a = d.alias;
      const base = `FROM ${d.table} ${a} WHERE ${where(d, '', cutoff)}`;
      const q = async (sql) => (await pool.query(sql, [cutoff])).rows[0];
      const all = await q(`SELECT COUNT(*)::int AS n ${base}`);
      const el = await q(`SELECT COUNT(*)::int AS n, ${d.bytes}::bigint AS b ${base} AND (${d.eligible})`);
      const arch = await q(`SELECT COUNT(*)::int AS n ${base} AND ${isArch(d)}`);
      const archivable = await q(`SELECT COUNT(*)::int AS n ${base} AND (${d.eligible}) AND NOT (${isArch(d)})`);
      out[sc] = { available: true, deletable: el.n, archivable: archivable.n, archived: arch.n, protected: all.n - el.n, bytes: Number(el.b) };
    }
    return out;
  }

  const prep = async (req, reply) => {
    const p = parse(req.body);
    if (p.error) { reply.code(400).send({ error: p.error }); return null; }
    const avail = await have();
    for (const t of Object.keys(DEF)) if (avail[t] && !DEF[t].sidecar && !(await archivedHas(DEF[t].table))) avail[t] = false;
    return { ...p, avail };
  };

  let busy = false;
  const exclusive = async (reply, fn) => {
    if (busy) return reply.code(409).send({ error: 'Başka bir temizlik sürüyor, birkaç saniye sonra tekrar deneyin.' });
    busy = true; try { return await fn(); } finally { busy = false; }
  };
  const audit = (type, detail) => pool.query('INSERT INTO events(device_id,event_type,detail) VALUES(NULL,$1,$2)', [type, JSON.stringify(detail)]).catch(() => {});

  app.post('/api/housekeeping/preview', guard, async (req, reply) => {
    const p = await prep(req, reply); if (!p) return;
    return { ok: true, counts: await preview(p.scopes, p.cutoff, p.avail) };
  });

  const mutate = (action) => async (req, reply) => {
    const p = await prep(req, reply); if (!p) return;
    if (action === 'delete' && req.body?.confirm !== true) return reply.code(400).send({ error: 'Kalıcı silme için onay gerekli.' });
    return exclusive(reply, async () => {
      const done = {};
      for (const sc of p.scopes) {
        if (!p.avail[sc]) { done[sc] = 0; continue; }
        const d = DEF[sc], a = d.alias;
        if (d.sidecar && action !== 'delete') {
          done[sc] = action === 'archive'
            ? (await pool.query(`INSERT INTO events_archive(event_id) SELECT e.id FROM events e WHERE ${where(d, `${d.eligible}) AND NOT (${isArch(d)}`, p.cutoff)} ON CONFLICT DO NOTHING RETURNING 1`, [p.cutoff])).rowCount
            : (await pool.query(`DELETE FROM events_archive a USING events e WHERE a.event_id=e.id AND ${where(d, '', p.cutoff)} RETURNING 1`, [p.cutoff])).rowCount;
        } else if (action === 'archive') {
          done[sc] = (await pool.query(`UPDATE ${d.table} ${a} SET archived_at=NOW() WHERE ${where(d, `${d.eligible}) AND (${a}.archived_at IS NULL`, p.cutoff)} RETURNING 1`, [p.cutoff])).rowCount;
        } else if (action === 'restore') {
          done[sc] = (await pool.query(`UPDATE ${d.table} ${a} SET archived_at=NULL WHERE ${where(d, `${a}.archived_at IS NOT NULL`, p.cutoff)} RETURNING 1`, [p.cutoff])).rowCount;
        } else {
          const ret = sc === 'collections' ? 's.folder' : sc === 'transfers' ? 't.id' : '1';
          const r = await pool.query(`DELETE FROM ${d.table} ${a} WHERE ${where(d, d.eligible, p.cutoff)} RETURNING ${ret} AS k`, [p.cutoff]);
          done[sc] = r.rowCount;
          if (d.sidecar) await pool.query(`DELETE FROM events_archive WHERE event_id NOT IN (SELECT id FROM events)`);
          if (sc === 'collections') for (const x of r.rows) await safeRm(COLLECTED, String(x.k));
          if (sc === 'transfers') for (const x of r.rows) if (ID48.test(x.k)) await safeRm(STAGING, x.k);
        }
      }
      await audit('housekeeping.' + action, { scopes: p.scopes, cutoff: p.cutoff, done });
      return { ok: true, done };
    });
  };
  app.post('/api/housekeeping/archive', guard, mutate('archive'));
  app.post('/api/housekeeping/restore', guard, mutate('restore'));
  app.post('/api/housekeeping/delete', guard, mutate('delete'));
}
