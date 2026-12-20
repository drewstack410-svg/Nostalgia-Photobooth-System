/**
 * Booth controller
 * Desktop kiosks register themselves in Firestore through this API.
 */

const crypto = require('crypto');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { firebaseAdminApp } = require('../config/firebaseAdmin');

const BOOTHS = 'booths';
const DEFAULT_BOOTH_NAME = 'Nostalgia Photobooth';

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

function normalizeName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  return name.slice(0, 80) || DEFAULT_BOOTH_NAME;
}

function publicBooth(id, data = {}) {
  return {
    id,
    name: data.name || DEFAULT_BOOTH_NAME,
    createdAt: data.createdAt?.toDate?.()?.toISOString?.() || data.createdAt || null,
    updatedAt: data.updatedAt?.toDate?.()?.toISOString?.() || data.updatedAt || null,
    upload: data.upload || {
      status: 'idle',
      progress: 0,
      pendingCount: 0,
      uploadingCount: 0,
      failedCount: 0,
      doneCount: 0,
      currentSessionId: '',
      currentShortCode: '',
      message: 'No uploads in progress',
    },
  };
}

function requireFirebase(res) {
  if (firebaseAdminApp) return true;
  res.status(503).json({
    success: false,
    error: 'Firebase Admin is not configured.',
  });
  return false;
}

function clampCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), 10000);
}

function clampProgress(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function normalizeUploadStatus(body = {}) {
  const allowed = new Set(['idle', 'pending', 'uploading', 'failed', 'done']);
  const status = allowed.has(body.status) ? body.status : 'idle';
  return {
    status,
    progress: clampProgress(body.progress),
    pendingCount: clampCount(body.pendingCount),
    uploadingCount: clampCount(body.uploadingCount),
    failedCount: clampCount(body.failedCount),
    doneCount: clampCount(body.doneCount),
    currentSessionId: String(body.currentSessionId || '').slice(0, 80),
    currentShortCode: String(body.currentShortCode || '').slice(0, 24),
    message: String(body.message || '').trim().slice(0, 160) || 'No uploads in progress',
    updatedAt: FieldValue.serverTimestamp(),
  };
}

/**
 * POST /api/booths/register
 * Creates a Firebase booth id for this desktop machine.
 */
async function register(req, res) {
  try {
    if (!requireFirebase(res)) return;

    const db = getFirestore(firebaseAdminApp);
    const token = crypto.randomBytes(32).toString('hex');
    const name = normalizeName(req.body?.name);
    const ref = db.collection(BOOTHS).doc();

    await ref.set({
      name,
      tokenHash: hashToken(token),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      lastSeenAt: FieldValue.serverTimestamp(),
      upload: {
        status: 'idle',
        progress: 0,
        pendingCount: 0,
        uploadingCount: 0,
        failedCount: 0,
        doneCount: 0,
        currentSessionId: '',
        currentShortCode: '',
        message: 'Booth initialized',
        updatedAt: FieldValue.serverTimestamp(),
      },
    });

    const snap = await ref.get();
    return res.status(201).json({
      success: true,
      data: {
        ...publicBooth(ref.id, snap.data()),
        token,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to register booth.',
    });
  }
}

/**
 * GET /api/booths/me
 */
async function getMe(req, res) {
  try {
    await req.boothRef.update({
      lastSeenAt: FieldValue.serverTimestamp(),
    });
    const snap = await req.boothRef.get();
    return res.json({
      success: true,
      data: publicBooth(snap.id, snap.data()),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to load booth.',
    });
  }
}

/**
 * PATCH /api/booths/me
 * Updates the booth name stored in Firebase.
 */
async function updateMe(req, res) {
  try {
    const name = normalizeName(req.body?.name);
    await req.boothRef.update({
      name,
      updatedAt: FieldValue.serverTimestamp(),
      lastSeenAt: FieldValue.serverTimestamp(),
    });
    const snap = await req.boothRef.get();
    return res.json({
      success: true,
      data: publicBooth(snap.id, snap.data()),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to update booth.',
    });
  }
}

/**
 * PUT /api/booths/me/upload-status
 * Writes the current session-upload status for this booth.
 */
async function updateUploadStatus(req, res) {
  try {
    const upload = normalizeUploadStatus(req.body || {});
    await req.boothRef.update({
      upload,
      lastSeenAt: FieldValue.serverTimestamp(),
    });
    const snap = await req.boothRef.get();
    return res.json({
      success: true,
      data: publicBooth(snap.id, snap.data()),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to update upload status.',
    });
  }
}

module.exports = {
  register,
  getMe,
  updateMe,
  updateUploadStatus,
  hashToken,
};
