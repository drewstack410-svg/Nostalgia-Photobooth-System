/**
 * Cloudflare R2 settings for booth gallery sessions.
 */

function readEnv(name) {
  return String(process.env[name] || '').trim();
}

function getR2Config() {
  const accountId = readEnv('R2_ACCOUNT_ID');
  const accessKeyId = readEnv('R2_ACCESS_KEY_ID');
  const secretAccessKey = readEnv('R2_SECRET_ACCESS_KEY');
  const bucket = readEnv('R2_BUCKET');
  const publicUrl = (readEnv('R2_PUBLIC_URL') || readEnv('VITE_R2_PUBLIC_URL')).replace(/\/+$/, '');
  const folder = (readEnv('R2_FOLDER') || readEnv('VITE_R2_FOLDER') || 'nostalgia-photobooth').replace(
    /^\/+|\/+$/g,
    ''
  );
  const galleryBaseUrl = (
    readEnv('GALLERY_BASE_URL') ||
    readEnv('VITE_GALLERY_BASE_URL') ||
    'https://nostalgia-photobooth-system-qr.vercel.app'
  ).replace(/\/+$/, '');

  const missing = [];
  if (!accountId) missing.push('R2_ACCOUNT_ID');
  if (!accessKeyId) missing.push('R2_ACCESS_KEY_ID');
  if (!secretAccessKey) missing.push('R2_SECRET_ACCESS_KEY');
  if (!bucket) missing.push('R2_BUCKET');
  if (!publicUrl) missing.push('R2_PUBLIC_URL');

  return {
    ok: missing.length === 0,
    missing,
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicUrl,
    folder,
    galleryBaseUrl,
  };
}

module.exports = {
  getR2Config,
};
