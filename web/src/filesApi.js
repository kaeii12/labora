// Labora v0.6.0 — Dosya Yönetimi API istemcisi (yalnızca mevcut oturum çerezi; ek anahtar yok)
async function req(method, path, body) {
  try {
    const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data };
  } catch { return { ok: false, status: 0, data: { error: 'Sunucuya ulaşılamadı' } }; }
}
export const filesConfig = () => req('GET', '/api/files/config');
export const listTransfers = () => req('GET', '/api/files/transfers');
export const createTransfer = (b) => req('POST', '/api/files/transfers', b);
export const cancelTransfer = (id, deviceId) => req('POST', `/api/files/transfers/${id}/cancel`, deviceId ? { deviceId } : {});
export const retryTransfer = (id, deviceId) => req('POST', `/api/files/transfers/${id}/retry`, deviceId ? { deviceId } : {});
export const listCollections = (archived) => req('GET', '/api/files/collections' + (archived ? '?archived=1' : ''));
export const archiveCollection = (id, archived = true) => req('POST', `/api/files/collections/${id}/archive`, { archived });
export const createCollection = (b) => req('POST', '/api/files/collections', b);
export const closeCollection = (id) => req('POST', `/api/files/collections/${id}/close`, {});
export const zipUrl = (id) => `/api/files/collections/${id}/zip`;
export const submissionUrl = (id) => `/api/files/submissions/${id}/download`;

/** Dosyayı akış olarak yükler (tarayıcı dosyayı bütünüyle RAM'e almaz); ilerleme ve iptal destekler. */
export function uploadFile(path, file, onProgress) {
  const xhr = new XMLHttpRequest();
  const done = new Promise((resolve) => {
    xhr.open('PUT', path);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded, e.total); };
    xhr.onload = () => { let data = {}; try { data = JSON.parse(xhr.responseText); } catch { /* boş */ } resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data }); };
    xhr.onerror = () => resolve({ ok: false, status: 0, data: { error: 'Yükleme sırasında bağlantı koptu' } });
    xhr.onabort = () => resolve({ ok: false, status: 0, aborted: true, data: { error: 'Yükleme iptal edildi' } });
    xhr.send(file);
  });
  return { done, abort: () => xhr.abort() };
}

export const STATUS_TR = { queued: 'Bekliyor', sending: 'Gönderiliyor', completed: 'Tamamlandı', failed: 'Başarısız', cancelled: 'İptal edildi', offline: 'Çevrimdışı' };
export const fmtSize = (n) => { n = Number(n) || 0; if (n < 1024) return `${n} B`; if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`; if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`; return `${(n / 1073741824).toFixed(2)} GB`; };
export const extOf = (name) => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; };
