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

function publicDevice(device) {
  if (!device || typeof device !== 'object') return null;
  return {
    hostname: device.hostname || '',
    platform: device.platform || '',
    osType: device.osType || '',
    osRelease: device.osRelease || '',
    osVersion: device.osVersion || '',
    arch: device.arch || '',
    cpuModel: device.cpuModel || '',
    cpuCount: Number(device.cpuCount) || 0,
    totalMemoryBytes: Number(device.totalMemoryBytes) || 0,
    freeMemoryBytes: Number(device.freeMemoryBytes) || 0,
    appVersion: device.appVersion || '',
    electronVersion: device.electronVersion || '',
    chromeVersion: device.chromeVersion || '',
    nodeVersion: device.nodeVersion || '',
    locale: device.locale || '',
    timezone: device.timezone || '',
    localAddresses: Array.isArray(device.localAddresses) ? device.localAddresses : [],
    displays: Array.isArray(device.displays) ? device.displays : [],
    screenWidth: Number(device.screenWidth) || 0,
    screenHeight: Number(device.screenHeight) || 0,
    orientation: device.orientation || '',
    kioskId: device.kioskId || '',
    cameras: Array.isArray(device.cameras) ? device.cameras : [],
    printers: Array.isArray(device.printers) ? device.printers : [],
    updatedAt: device.updatedAt?.toDate?.()?.toISOString?.() || device.updatedAt || null,
  };
}

function publicBooth(id, data = {}) {
  return {
    id,
    name: data.name || DEFAULT_BOOTH_NAME,
    createdAt: data.createdAt?.toDate?.()?.toISOString?.() || data.createdAt || null,
    updatedAt: data.updatedAt?.toDate?.()?.toISOString?.() || data.updatedAt || null,
    device: publicDevice(data.device),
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

function clipText(value, max) {
  return String(value || '').trim().slice(0, max);
}

function clipList(value, maxItems, maxLen) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => clipText(item, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function clampInt(value, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), max);
}

function normalizeDisplays(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).map((display) => ({
    width: clampInt(display?.width, 20000),
    height: clampInt(display?.height, 20000),
    scaleFactor: Math.min(8, Math.max(0, Number(display?.scaleFactor) || 1)),
    rotation: clampInt(display?.rotation, 360),
    primary: Boolean(display?.primary),
  }));
}

function normalizeDevice(body = {}) {
  const orientation = body.orientation === 'portrait' ? 'portrait' : 'landscape';
  return {
    hostname: clipText(body.hostname, 80),
    platform: clipText(body.platform, 32),
    osType: clipText(body.osType, 40),
    osRelease: clipText(body.osRelease, 40),
    osVersion: clipText(body.osVersion, 80),
    arch: clipText(body.arch, 16),
    cpuModel: clipText(body.cpuModel, 120),
    cpuCount: clampInt(body.cpuCount, 256),
    totalMemoryBytes: clampInt(body.totalMemoryBytes, Number.MAX_SAFE_INTEGER),
    freeMemoryBytes: clampInt(body.freeMemoryBytes, Number.MAX_SAFE_INTEGER),
    appVersion: clipText(body.appVersion, 32),
    electronVersion: clipText(body.electronVersion, 32),
    chromeVersion: clipText(body.chromeVersion, 32),
    nodeVersion: clipText(body.nodeVersion, 32),
    locale: clipText(body.locale, 24),
    timezone: clipText(body.timezone, 64),
    localAddresses: clipList(body.localAddresses, 8, 64),
    displays: normalizeDisplays(body.displays),
    screenWidth: clampInt(body.screenWidth, 20000),
    screenHeight: clampInt(body.screenHeight, 20000),
    orientation,
    kioskId: clipText(body.kioskId, 80),
    cameras: clipList(body.cameras, 12, 120),
    printers: clipList(body.printers, 12, 120),
    updatedAt: FieldValue.serverTimestamp(),
  };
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
 * PUT /api/booths/me/device
 * Stores this machine's details on the booth document.
 */
async function updateDevice(req, res) {
  try {
    const device = normalizeDevice(req.body || {});
    if (!device.hostname && !device.platform) {
      return res.status(400).json({
        success: false,
        error: 'Device details are required.',
      });
    }

    await req.boothRef.update({
      device,
      lastSeenAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    const snap = await req.boothRef.get();
    return res.json({
      success: true,
      data: publicBooth(snap.id, snap.data()),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to update device details.',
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
  updateDevice,
  updateUploadStatus,
  hashToken,
};
