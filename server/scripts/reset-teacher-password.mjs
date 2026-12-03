// Panelden değiştirilen öğretmen şifresini siler; .env içindeki TEACHER_PASSWORD yeniden geçerli olur.
// Kullanım (server klasöründe):  node --env-file=.env scripts/reset-teacher-password.mjs
import pg from 'pg';
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL yok (.env okunamadı).'); process.exit(1); }
const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
try {
  const r = await c.query(`DELETE FROM app_settings WHERE key='teacher_password_hash'`);
  console.log(r.rowCount ? 'Panelden belirlenen şifre silindi. .env içindeki TEACHER_PASSWORD geçerli. Sunucuyu yeniden başlatın.' : 'Panelden belirlenmiş şifre yoktu; .env şifresi zaten geçerli.');
} catch (e) { console.error(e.code === '42P01' ? 'Henüz hiç şifre değiştirilmemiş (ayar tablosu yok).' : e.message); }
await c.end();
