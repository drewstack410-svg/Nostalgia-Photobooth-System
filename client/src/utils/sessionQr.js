import QRCode from 'qrcode';

const GALLERY_BASE_URL = String(
  import.meta.env.VITE_GALLERY_BASE_URL || 'https://nostalgia-photobooth-system-qr.vercel.app',
).replace(/\/+$/, '');

const cache = new Map();
let queue = Promise.resolve();

function enqueue(task) {
  const run = queue.then(task, task);
  queue = run.then(() => undefined, () => undefined);
  return run;
}

export function sessionGalleryUrl(session) {
  const stored = String(session?.galleryUrl || '').trim();
  if (/^https?:\/\//i.test(stored)) return stored;
  const code = String(session?.code || '').trim().toLowerCase();
  return code ? `${GALLERY_BASE_URL}/?s=${encodeURIComponent(code)}` : '';
}

function drawQr(url, width) {
  const colors = { dark: '#3d2b1f', light: '#f5f0e1' };
  return QRCode.toDataURL(url, {
    width,
    margin: 2,
    color: colors,
    errorCorrectionLevel: 'M',
  }).catch(() => QRCode.toDataURL(url, {
    width,
    margin: 2,
    color: colors,
    errorCorrectionLevel: 'L',
  }));
}

export function encodeSessionQr(url, width = 600, queued = false) {
  const key = `${width}:${url}`;
  if (!url) return Promise.resolve('');
  if (cache.has(key)) return cache.get(key);
  const pending = queued ? enqueue(() => drawQr(url, width)) : drawQr(url, width);
  cache.set(key, pending);
  pending.catch(() => cache.delete(key));
  return pending;
}
