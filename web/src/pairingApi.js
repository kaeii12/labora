// Otomatik eşleştirme: öğretmen paneli istemcisi (PAIRING_API_CONTRACT.md, v0.5.4 TASLAK).
// Bu uç noktalar sunucuda henüz YOKTUR. Özellik derleme sırasında VITE_PAIRING_REQUESTS=1 ile açılır;
// varsayılan KAPALIDIR ve kapalıyken hiçbir istek gönderilmez.

// v0.6.1: varsayılan AÇIK (derleme bayrağı unutulunca arayüz kaybolmasın). Kapatmak için VITE_PAIRING_REQUESTS=0.
export const PAIRING_REQUESTS_ENABLED = import.meta.env.VITE_PAIRING_REQUESTS !== '0';

const ERRORS = {
  unauthorized: 'Oturum süresi doldu. Yeniden giriş yapın.',
  request_not_found: 'İstek bulunamadı (süresi dolmuş olabilir).',
  request_not_pending: 'Bu istek zaten sonuçlandırılmış.',
  request_expired: 'İstek süresi doldu. Öğrenci bilgisayarı yeni bir kod gösterecek.',
  device_exists: 'Bu kimlikle kayıtlı bir cihaz zaten var. Aynı bilgisayar değilse onaylamayın.',
  device_blocked: 'Cihaz engelli. Önce "Cihaz listesi"nden engeli kaldırın.',
  invalid_request: 'Geçersiz istek.',
  pairing_closed: 'Eşleştirme kapalı.',
  rate_limited: 'Çok fazla istek. Biraz bekleyin.',
  server_error: 'Sunucu hatası.'
};

async function call(path, { method = 'GET', body } = {}) {
  let r;
  try {
    r = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store'
    });
  } catch {
    return { ok: false, status: 0, code: 'network', message: 'Sunucuya ulaşılamadı.', data: {} };
  }
  const data = await r.json().catch(() => ({}));
  if (r.ok) return { ok: true, status: r.status, data };
  const code = typeof data.code === 'string' ? data.code : '';
  return { ok: false, status: r.status, code, data,
    message: ERRORS[code] || (typeof data.error === 'string' ? data.error : 'İşlem başarısız.') };
}

// T1
export const listRequests = () => call('/api/pairing/requests?recent=1');
// T2 (displayName: öğretmenin düzenlediği ad; replaceExisting yalnızca bilerek)
export const approveRequest = (id, { displayName, replaceExisting = false } = {}) =>
  call(`/api/pairing/requests/${encodeURIComponent(id)}/approve`, { method: 'POST', body: { displayName, replaceExisting } });
// T3
export const rejectRequest = id =>
  call(`/api/pairing/requests/${encodeURIComponent(id)}/reject`, { method: 'POST', body: {} });
// T4 (isteğe bağlı)
export const setWindow = (open, minutes = 10) =>
  call('/api/pairing/window', { method: 'POST', body: { open, minutes } });
