// Kullanım:  node scripts/migrate-0600.mjs            → v0.6.0 tablolarını oluşturur (tekrar çalıştırılabilir)
//            node scripts/migrate-0600.mjs --rollback → v0.6.0 tablolarını siler
//            node scripts/migrate-0600.mjs --check    → yalnızca durumu gösterir
import 'dotenv/config';
import fs from 'node:fs';
import pg from 'pg';
const arg = process.argv[2] || '';
const file = arg === '--rollback' ? '0600_file_transfers.rollback.sql' : '0600_file_transfers.sql';
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL tanımlı değil (server/.env).'); process.exit(1); }
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  if (arg === '--check') {
    const r = await client.query(`SELECT to_regclass('file_transfers') IS NOT NULL AS ok`);
    console.log(r.rows[0].ok ? 'v0.6.0 tabloları mevcut.' : 'v0.6.0 tabloları YOK (migrate-0600 çalıştırın).');
  } else {
    await client.query(fs.readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    console.log((arg === '--rollback' ? 'Geri alındı: ' : 'Uygulandı: ') + file);
  }
} catch (e) { console.error('Hata:', e.message); process.exitCode = 1; }
await client.end();
