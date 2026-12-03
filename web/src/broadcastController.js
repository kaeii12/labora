// Labora v0.6.1 adayı — Öğretmen ekranı yayını: tarayıcı tarafı denetleyici (tek örnek).
// Yayın bir React bileşenine bağlı DEĞİLDİR: öğretmen başka sayfaya geçse de yayın sürer, yalnızca Durdur / paylaşım bitişi / sekme kapanışı bitirir.
// Kare üretimi bir Web Worker'dadır (MediaStreamTrackProcessor → OffscreenCanvas → JPEG): sekme arka plana düşse de zamanlayıcılar kısılmaz.
// Worker/MediaStreamTrackProcessor yoksa ana iş parçacığında çalışan yedek yol kullanılır (arka planda yavaşlayabilir; arayüz bunu belirtir).

export const BROADCAST = { maxWidth: 1280, fps: 6, quality: 0.62, maxFrameBytes: 240 * 1024 };

const state = { phase: 'idle', error: '', sessionId: null, mode: null, fallback: false, sent: 0, kbps: 0 };
const listeners = new Set();
export const getBroadcastState = () => state;
export const subscribeBroadcast = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const set = (p) => { Object.assign(state, p); for (const f of listeners) f({ ...state }); };

let stream = null, worker = null, ws = null, timer = null, statTimer = null, bytesWindow = 0, fallbackVideo = null;

const WORKER_SRC = `
let reader = null, running = false, pending = null, timerId = null, last = 0, canvas = null, ctx = null, o = null;
async function encode() {
  timerId = null;
  const frame = pending; pending = null; if (!frame || !running) { frame && frame.close(); return; }
  try {
    const w = frame.displayWidth, h = frame.displayHeight, sc = Math.min(1, o.maxWidth / w), cw = Math.max(2, Math.round(w * sc)), ch = Math.max(2, Math.round(h * sc));
    if (!canvas || canvas.width !== cw || canvas.height !== ch) { canvas = new OffscreenCanvas(cw, ch); ctx = canvas.getContext('2d'); }
    ctx.drawImage(frame, 0, 0, cw, ch);
    let q = o.quality, blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: q });
    while (blob.size > o.maxBytes && q > 0.3) { q *= 0.75; blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: q }); }
    if (blob.size <= o.maxBytes) { const buf = await blob.arrayBuffer(); postMessage({ type: 'frame', buf }, [buf]); }
  } catch (e) { postMessage({ type: 'error', message: String(e && e.message || e) }); }
  finally { frame.close(); last = performance.now(); if (pending && running && !timerId) schedule(); }
}
function schedule() { const gap = 1000 / o.fps, wait = Math.max(0, gap - (performance.now() - last)); timerId = setTimeout(encode, wait); }
async function run(readable) {
  reader = readable.getReader();
  try {
    while (running) {
      const r = await reader.read(); if (r.done) break;
      if (pending) pending.close();            // yetişilemeyen eski kare atılır; EN SON kare mutlaka gönderilir (ekran takılı kalmaz)
      pending = r.value; if (!timerId) schedule();
    }
  } catch (e) { /* iz kapandı */ }
  postMessage({ type: 'ended' });
}
onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') { o = m.opts; running = true; run(m.readable); }
  else if (m.type === 'stop') { running = false; if (timerId) clearTimeout(timerId); try { reader && reader.cancel(); } catch (x) {} if (pending) pending.close(); }
};
`;

function sendFrame(buf) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 512 * 1024) return;        // ağ yetişmiyor: kare atla (gecikme birikmesin)
  ws.send(buf); state.sent++; bytesWindow += buf.byteLength;
}

async function post(path, body) {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  } catch { return { ok: false, status: 0, data: { error: 'Sunucuya ulaşılamadı' } }; }
}

function cleanupLocal() {
  clearInterval(timer); clearInterval(statTimer); timer = statTimer = null;
  try { worker?.postMessage({ type: 'stop' }); worker?.terminate(); } catch { /* zaten kapalı */ }
  worker = null;
  if (fallbackVideo) { fallbackVideo.srcObject = null; fallbackVideo = null; }
  try { stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); } catch { /* */ }
  stream = null;
  try { if (ws) { ws.onclose = null; ws.close(1000, 'stop'); } } catch { /* */ }
  ws = null; bytesWindow = 0;
}

export async function stopBroadcast() {
  if (state.phase === 'idle') return;
  set({ phase: 'stopping' });
  cleanupLocal();
  await post('/api/broadcast/stop');
  set({ phase: 'idle', sessionId: null, sent: 0, kbps: 0 });
}

/** @param {{mode:'all'|'selected', deviceIds?:string[], title?:string}} opts */
export async function startBroadcast(opts) {
  if (state.phase !== 'idle') return;
  set({ phase: 'starting', error: '', sent: 0, kbps: 0, fallback: false });
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    return set({ phase: 'idle', error: 'Bu adreste tarayıcı ekran yakalamaya izin vermiyor. Paneli http://localhost:3001 (veya HTTPS) adresiyle açın.' });
  }
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 10, max: 15 }, width: { max: 1920 }, height: { max: 1080 } }, audio: false, selfBrowserSurface: 'exclude' });
  } catch (e) {
    stream = null;
    return set({ phase: 'idle', error: e && e.name === 'NotAllowedError' ? 'Ekran paylaşımı izni verilmedi veya pencere seçilmedi.' : 'Ekran yakalama başlatılamadı: ' + (e && e.message || e) });
  }
  const track = stream.getVideoTracks()[0];
  const r = await post('/api/broadcast/start', { mode: opts.mode, deviceIds: opts.deviceIds, title: opts.title });
  if (!r.ok) { cleanupLocal(); return set({ phase: 'idle', error: r.data.error || ('Yayın başlatılamadı (' + r.status + ')') }); }
  const { sessionId, sourcePath } = r.data;
  set({ sessionId, mode: opts.mode });

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}${sourcePath}`); ws.binaryType = 'arraybuffer';
  ws.onopen = () => { startPipeline(track); set({ phase: 'live' }); };
  ws.onerror = () => { /* onclose işler */ };
  ws.onclose = () => { if (state.phase === 'live' || state.phase === 'starting') { cleanupLocal(); set({ phase: 'idle', sessionId: null, error: 'Sunucu bağlantısı koptu; yayın sona erdi.' }); } };
  track.onended = () => { stopBroadcast(); };   // tarayıcının "Paylaşımı durdur" düğmesi
  statTimer = setInterval(() => { set({ kbps: Math.round(bytesWindow * 8 / 1024) }); bytesWindow = 0; }, 1000);
}

function startPipeline(track) {
  if (typeof MediaStreamTrackProcessor !== 'undefined' && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
    try {
      const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
      worker = new Worker(url); URL.revokeObjectURL(url);
      worker.onmessage = (e) => { const m = e.data; if (m.type === 'frame') sendFrame(m.buf); else if (m.type === 'ended' && state.phase === 'live') stopBroadcast(); };
      const proc = new MediaStreamTrackProcessor({ track });
      worker.postMessage({ type: 'start', readable: proc.readable, opts: { maxWidth: BROADCAST.maxWidth, fps: BROADCAST.fps, quality: BROADCAST.quality, maxBytes: BROADCAST.maxFrameBytes } }, [proc.readable]);
      return;
    } catch { try { worker?.terminate(); } catch { /* */ } worker = null; }
  }
  // Yedek yol (ana iş parçacığı): sekme arka plandayken zamanlayıcı kısılabilir
  set({ fallback: true });
  fallbackVideo = document.createElement('video'); fallbackVideo.muted = true; fallbackVideo.playsInline = true; fallbackVideo.srcObject = stream; fallbackVideo.play().catch(() => {});
  const canvas = document.createElement('canvas'); let busy = false;
  timer = setInterval(() => {
    const v = fallbackVideo; if (!v || busy || !v.videoWidth) return; busy = true;
    const sc = Math.min(1, BROADCAST.maxWidth / v.videoWidth); canvas.width = Math.round(v.videoWidth * sc); canvas.height = Math.round(v.videoHeight * sc);
    canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(async (b) => { try { if (b && b.size <= BROADCAST.maxFrameBytes) sendFrame(await b.arrayBuffer()); } finally { busy = false; } }, 'image/jpeg', BROADCAST.quality);
  }, 1000 / BROADCAST.fps);
}

/** Öğrenci ekranı büyütülünce Agent'a geçici yüksek kalite isteği (Agent 45 sn sonra kendiliğinden eski haline döner). */
export const watchDevice = (deviceId, on) => post('/api/watch', { deviceId, on });
