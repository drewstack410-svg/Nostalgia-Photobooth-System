/**
 * Session gallery mail, sent by this API over SMTP.
 */

const nodemailer = require('nodemailer');

function smtpConfig() {
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASSWORD || process.env.SMTP_PASS || '').trim();
  if (!user || !pass) return null;

  const port = Number.parseInt(process.env.SMTP_PORT, 10);
  return {
    host: String(process.env.SMTP_HOST || 'smtp.gmail.com').trim(),
    port: Number.isFinite(port) ? port : 587,
    secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true',
    auth: { user, pass },
  };
}

function fromAddress() {
  const from = String(process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER || '').trim();
  return from ? `Nostalgia Photobooth <${from}>` : '';
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function sendSessionGalleryEmail({ to, galleryUrl, code, boothName }) {
  const config = smtpConfig();
  if (!config) {
    const error = new Error('SMTP is not configured.');
    error.status = 503;
    throw error;
  }

  const email = String(to || '').trim().toLowerCase();
  const link = String(galleryUrl || '').trim();
  if (!email || !link) {
    const error = new Error('Guest email and gallery link are required.');
    error.status = 400;
    throw error;
  }

  const name = String(boothName || 'Nostalgia Photobooth').trim() || 'Nostalgia Photobooth';
  const sessionCode = String(code || '').trim().toUpperCase();
  const transporter = nodemailer.createTransport({
    ...config,
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 20000,
  });

  await transporter.sendMail({
    from: fromAddress(),
    to: email,
    subject: `Your photos from ${name}`,
    text: [
      `Your photos from ${name} are ready.`,
      sessionCode ? `Session: ${sessionCode}` : '',
      `Open your gallery: ${link}`,
    ].filter(Boolean).join('\n'),
    html: `
      <p>Your photos from <strong>${escapeHtml(name)}</strong> are ready.</p>
      ${sessionCode ? `<p>Session: <strong>${escapeHtml(sessionCode)}</strong></p>` : ''}
      <p><a href="${escapeHtml(link)}">Open your gallery</a></p>
    `,
  });
}

module.exports = {
  sendSessionGalleryEmail,
  smtpConfig,
};
