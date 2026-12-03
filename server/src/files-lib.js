// Labora v0.6.0 — Dosya modülü yardımcıları (bağımlılıksız; yalnızca Node çekirdeği)
import { createHash, randomBytes } from 'node:crypto';
import { Transform } from 'node:stream';
import zlib from 'node:zlib';
import fs from 'node:fs';

// ---------------- Dosya adı / uzantı güvenliği ----------------
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function extOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : '';
}

/** Her türlü yol / özel karakter girişimini etkisiz hale getirir. Asla boş dönmez. */
export function sanitizeFileName(input, fallback = 'dosya') {
  let s = typeof input === 'string' ? input.normalize('NFC') : '';
  s = s.split(/[\\/]/).pop() || '';                      // dizin parçalarını at (../ dahil)
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_');   // Windows'ta geçersiz karakterler (':' = ADS)
  s = s.replace(/[‎‏‪-‮⁦-⁩]/g, ''); // yön değiştirme (RLO) hileleri
  s = s.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');   // baştaki/sondaki nokta ve boşluk
  if (!s || s === '.' || s === '..') s = fallback;
  const ext = extOf(s);
  let base = ext ? s.slice(0, s.length - ext.length - 1) : s;
  if (RESERVED.test(base)) base = '_' + base;
  const max = 120;
  if (base.length + (ext ? ext.length + 1 : 0) > max) base = base.slice(0, max - (ext ? ext.length + 1 : 0));
  return ext ? `${base}.${ext}` : base;
}

/** Klasör adı (toplama oturumu / cihaz). */
export function sanitizeFolderName(input, fallback = 'Oturum') {
  const tr = { 'ç': 'c', 'Ç': 'C', 'ğ': 'g', 'Ğ': 'G', 'ı': 'i', 'İ': 'I', 'ö': 'o', 'Ö': 'O', 'ş': 's', 'Ş': 'S', 'ü': 'u', 'Ü': 'U' };
  let s = String(input ?? '').replace(/[çÇğĞıİöÖşŞüÜ]/g, c => tr[c]).normalize('NFKD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^[_.\-]+|[_.\-]+$/g, '').slice(0, 60);
  if (!s || RESERVED.test(s)) s = fallback;
  return s;
}

export const DEFAULT_ALLOWED_EXT = [
  'pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf',
  'txt', 'md', 'csv', 'json', 'xml', 'html', 'htm', 'css', 'sql', 'ipynb',
  'png', 'jpg', 'jpeg', 'gif', 'bmp',
  'zip', 'sb3',
  'py', 'cs', 'csproj', 'sln', 'java', 'c', 'cpp', 'h', 'hpp', 'ino',
];
// Allowlist'te olsa bile hiçbir zaman kabul edilmez (çalıştırılabilir / betik / makrolu belge).
export const HARD_BLOCKED_EXT = new Set([
  'exe', 'msi', 'msp', 'bat', 'cmd', 'com', 'scr', 'pif', 'lnk', 'url', 'ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta',
  'jar', 'dll', 'sys', 'drv', 'ocx', 'reg', 'cpl', 'msc', 'gadget', 'inf', 'application', 'appref-ms', 'chm', 'iso', 'img', 'vhd', 'vhdx',
  'docm', 'xlsm', 'pptm', 'dotm', 'xltm', 'potm', 'ppam', 'xlam', 'sh', 'bash', 'apk', 'dmg', 'pkg', 'scf', 'sct', 'lib',
]);

export function parseAllowed(envValue) {
  if (!envValue) return new Set(DEFAULT_ALLOWED_EXT);
  const list = String(envValue).split(',').map(x => x.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
  return new Set(list.length ? list : DEFAULT_ALLOWED_EXT);
}

const BAD_MIME = /^(application\/(x-msdownload|x-dosexec|x-executable|x-msdos-program|x-msi|x-sh|x-bat|x-csh|java-archive|vnd\.microsoft\.portable-executable|x-ms-shortcut|hta)|text\/(x-shellscript|x-sh))$/;
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp']);

export function checkNameAndMime(fileName, mime, allowed) {
  const ext = extOf(fileName);
  if (!ext) return 'Dosya uzantısı yok';
  if (HARD_BLOCKED_EXT.has(ext)) return `".${ext}" uzantılı dosyalar güvenlik nedeniyle kabul edilmez`;
  if (!allowed.has(ext)) return `".${ext}" uzantısına izin verilmiyor`;
  // Çift uzantı hilesi: rapor.pdf.exe  /  foto.jpg.js  — iç uzantılardan biri engelliyse reddet.
  const parts = fileName.toLowerCase().split('.').slice(1);
  if (parts.slice(0, -1).some(p => HARD_BLOCKED_EXT.has(p))) return 'Dosya adında çalıştırılabilir uzantı var';
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  if (m) {
    if (BAD_MIME.test(m)) return 'Çalıştırılabilir dosya türü (MIME) kabul edilmez';
    if (m.startsWith('image/') && !IMAGE_EXT.has(ext) && ext !== 'svg') return 'Bildirilen MIME türü uzantıyla uyuşmuyor';
    if (IMAGE_EXT.has(ext) && !(m.startsWith('image/') || m === 'application/octet-stream')) return 'Bildirilen MIME türü uzantıyla uyuşmuyor';
    if (m === 'application/pdf' && ext !== 'pdf') return 'Bildirilen MIME türü uzantıyla uyuşmuyor';
    if ((m.startsWith('video/') || m.startsWith('audio/'))) return 'Ses/video dosyaları desteklenmiyor';
  }
  return null;
}

/** Dosyanın ilk baytlarına bakarak gerçek içerik türünü doğrular. null = sorun yok. */
export function sniffContent(fileName, head) {
  const ext = extOf(fileName);
  const b = head;
  const starts = (...bytes) => bytes.every((v, i) => b[i] === v);
  // Uzantı ne olursa olsun Windows çalıştırılabilir (PE) ve ELF dosyaları reddedilir.
  if (b.length >= 2 && b[0] === 0x4d && b[1] === 0x5a) {
    if (b.length >= 0x40) {
      const off = b.readUInt32LE(0x3c);
      if (off >= 0x40 && off + 4 <= b.length && b.toString('latin1', off, off + 4) === 'PE\0\0') return 'Çalıştırılabilir (PE) dosya içeriği algılandı';
      if (off + 4 > b.length) return 'Çalıştırılabilir (PE) dosya içeriği algılandı';
    } else return 'Çalıştırılabilir dosya içeriği algılandı';
  }
  if (starts(0x7f, 0x45, 0x4c, 0x46)) return 'Çalıştırılabilir (ELF) dosya içeriği algılandı';
  if (b.length === 0) return 'Dosya boş';
  const bad = 'Dosya içeriği uzantısıyla uyuşmuyor';
  if (ext === 'pdf') return b.subarray(0, 1024).includes('%PDF-') ? null : bad;
  if (ext === 'png') return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ? null : bad;
  if (ext === 'jpg' || ext === 'jpeg') return starts(0xff, 0xd8, 0xff) ? null : bad;
  if (ext === 'gif') return b.toString('latin1', 0, 4) === 'GIF8' ? null : bad;
  if (ext === 'bmp') return b.toString('latin1', 0, 2) === 'BM' ? null : bad;
  if (['zip', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'sb3'].includes(ext)) return starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06) ? null : bad;
  if (['doc', 'xls', 'ppt'].includes(ext)) return starts(0xd0, 0xcf, 0x11, 0xe0) ? null : bad;
  // Metin tabanlı türler: ikili (NUL içeren) içerik, UTF-16 BOM'u yoksa reddedilir.
  const utf16 = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff);
  if (!utf16 && b.includes(0)) return 'Metin dosyası beklenirken ikili içerik algılandı';
  if (starts(0x50, 0x4b, 0x03, 0x04) && ext !== 'zip') return bad; // zip'in metin uzantısıyla gizlenmesi
  return null;
}

// ---------------- Akış yardımcıları ----------------
export class Semaphore {
  constructor(max) { this.max = max; this.used = 0; }
  tryAcquire() { if (this.used >= this.max) return false; this.used++; return true; }
  release() { if (this.used > 0) this.used--; }
}

/** Boyutu sayar, SHA-256 hesaplar, ilk 8 KB'ı toplar ve sınır aşılırsa hata verir. */
export class Inspector extends Transform {
  constructor(maxBytes) {
    super();
    this.max = maxBytes; this.bytes = 0; this.hash = createHash('sha256'); this.head = Buffer.alloc(0);
  }
  _transform(chunk, _enc, cb) {
    this.bytes += chunk.length;
    if (this.bytes > this.max) { const e = new Error('Dosya boyut sınırını aşıyor'); e.code = 'TOO_LARGE'; return cb(e); }
    if (this.head.length < 8192) this.head = Buffer.concat([this.head, chunk.subarray(0, 8192 - this.head.length)]);
    this.hash.update(chunk);
    cb(null, chunk);
  }
  digest() { return this.hash.digest('hex'); }
}

export const newId = () => randomBytes(24).toString('hex'); // 48 hex: tahmin edilemez
export const ID48 = /^[0-9a-f]{48}$/;

// ---------------- Bağımlılıksız ZIP yazıcı (deflate + data descriptor, akışlı) ----------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32Update(crc, buf) {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/**
 * entries: [{ name: 'LAB-01/hesap.py', path: '/abs/yol', mtime: Date }]
 * out: yazılabilir akış. Toplam boyut 4 GB'ı aşmamalı (çağıran denetler).
 */
export async function writeZip(entries, out) {
  const central = [];
  let offset = 0;
  const write = (buf) => new Promise((res, rej) => { offset += buf.length; out.write(buf, e => e ? rej(e) : res()); });
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const { time, date } = dosDateTime(e.mtime || new Date());
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0808, 6); // bit3: data descriptor, bit11: UTF-8
    lh.writeUInt16LE(8, 8); lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12);
    lh.writeUInt16LE(nameBuf.length, 26);
    const headerOffset = offset;
    await write(Buffer.concat([lh, nameBuf]));
    let crc = 0, size = 0, csize = 0;
    const def = zlib.createDeflateRaw({ level: 6 });
    const src = fs.createReadStream(e.path);
    src.on('data', c => { crc = crc32Update(crc, c); size += c.length; });
    src.on('error', err => def.destroy(err));
    src.pipe(def);
    for await (const chunk of def) { csize += chunk.length; await write(chunk); }
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); dd.writeUInt32LE(csize, 8); dd.writeUInt32LE(size, 12);
    await write(dd);
    central.push({ nameBuf, crc, csize, size, headerOffset, time, date });
  }
  const cdStart = offset;
  for (const c of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0808, 8);
    h.writeUInt16LE(8, 10); h.writeUInt16LE(c.time, 12); h.writeUInt16LE(c.date, 14);
    h.writeUInt32LE(c.crc, 16); h.writeUInt32LE(c.csize, 20); h.writeUInt32LE(c.size, 24);
    h.writeUInt16LE(c.nameBuf.length, 28); h.writeUInt32LE(c.headerOffset, 42);
    await write(Buffer.concat([h, c.nameBuf]));
  }
  const cdSize = offset - cdStart;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(cdStart, 16);
  await write(end);
  await new Promise(res => out.end(res));
}
