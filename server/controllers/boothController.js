/**
 * Booth controller
 * Desktop kiosks register themselves in Firestore through this API.
 */

const crypto = require('crypto');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { firebaseAdminApp } = require('../config/firebaseAdmin');
const { syncGalleryCodes, readSessionMediaByCodes, mediaInventory, availableMedia, verifyUpload } = require('../services/r2Sessions');
const { getR2Config } = require('../config/r2');
const { sendSessionGalleryEmail } = require('../services/mail');

const BOOTHS = 'booths';
const DEFAULT_BOOTH_NAME = 'Nostalgia Photobooth';
const GENERAL_EVENT_ID = 'general';
const GENERAL_EVENT_NAME = 'General';

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

function normalizeName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  return name.slice(0, 80);
}

async function saveUniqueName(ref, data, create = false) {
  const key = data.name.toLowerCase();
  return ref.firestore.runTransaction(async tx => {
    // Serialize same-name requests before checking legacy and current booths.
    const lock = ref.firestore.collection('boothNameLocks').doc('name-' + Buffer.from(key).toString('hex'));
    await tx.get(lock);
    const booths = await tx.get(ref.parent.select('name'));
    if (booths.docs.some(doc => doc.id !== ref.id &&
      normalizeName(doc.data().name).toLowerCase() === key)) return false;
    tx.set(lock, { boothId: ref.id });
    if (create) tx.create(ref, data);
    else tx.update(ref, data);
    return true;
  });
}

function duplicateName(res) {
  return res.status(409).json({ success: false, code: 'BOOTH_NAME_TAKEN',
    error: 'This booth name is already taken. Please choose another name.' });
}

function normalizeFingerprint(value) {
  const fingerprint = String(value || '').trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(fingerprint) ? fingerprint : '';
}

function isoTime(value) {
  return value?.toDate?.()?.toISOString?.() || value || null;
}

function publicBooth(id, data = {}) {
  return {
    id,
    name: normalizeName(data.name),
    createdAt: isoTime(data.createdAt),
    updatedAt: isoTime(data.updatedAt),
    fingerprint: normalizeFingerprint(data.fingerprint),
    sessionCount: Number(data.sessionCount) || 0,
    lastSessionAt: isoTime(data.lastSessionAt),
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

function kioskFields(body) {
  const kioskId = typeof body?.kioskId === 'string' ? clipText(body.kioskId, 80) : '';
  return kioskId ? { kioskId } : {};
}

function galleryBooth(id, data = {}) {
  return {
    id,
    ...kioskFields(data),
    name: normalizeName(data.name),
    createdAt: isoTime(data.createdAt),
    lastSeenAt: isoTime(data.lastSeenAt),
    sessionCount: Number(data.sessionCount) || 0,
    lastSessionAt: isoTime(data.lastSessionAt),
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

function normalizeEmail(value) {
  const email = clipText(value, 120).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function rawEventId(value) {
  return clipText(value, 80).replace(/\//g, '');
}

function normalizeEventId(value) {
  return rawEventId(value) || GENERAL_EVENT_ID;
}

function publicEvent(id, data = {}) {
  return {
    id,
    name: clipText(data.name, 80) || (id === GENERAL_EVENT_ID ? GENERAL_EVENT_NAME : id),
    description: clipText(data.description, 240),
    date: clipText(data.date, 20),
    mode: clipText(data.mode, 20),
    sessionCount: Number(data.sessionCount) || 0,
    lastSessionAt: isoTime(data.lastSessionAt),
    createdAt: isoTime(data.createdAt),
    updatedAt: isoTime(data.updatedAt),
  };
}

function sessionGalleryUrl(code, stored) {
  const url = clipText(stored, 500);
  if (/^https?:\/\//i.test(url)) return url;
  const shortCode = String(code || '').trim().toLowerCase();
  if (!shortCode) return '';
  return `${getR2Config().galleryBaseUrl}/?s=${encodeURIComponent(shortCode)}`;
}

function clipUrlList(value, maxItems) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => clipText(item, 500))
    .filter((item) => /^https?:\/\//i.test(item))
    .slice(0, maxItems);
}

function normalizeSessionCode(value) {
  return clipText(value, 24).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function uniqueUrls(urls) {
  const seen = new Set();
  const out = [];
  for (const url of urls) {
    const value = String(url || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function publicSession(id, data = {}) {
  const photos = clipUrlList(data.photos, 24);
  const videos = uniqueUrls([
    ...clipUrlList(data.videos, 24),
    ...clipUrlList(data.fullVideos, 24),
  ]);
  return {
    code: data.code || id,
    sessionId: data.sessionId || '',
    title: data.title || DEFAULT_BOOTH_NAME,
    createdAt: isoTime(data.createdAt),
    photoCount: Number(data.photoCount) || photos.length,
    videoCount: Number(data.videoCount) || videos.length,
    coverUrl: clipText(data.coverUrl, 500),
    printUrl: clipText(data.printUrl, 500),
    gifUrl: clipText(data.gifUrl, 500),
    photos,
    videos,
    galleryUrl: sessionGalleryUrl(data.code || id, data.galleryUrl),
    email: normalizeEmail(data.email),
    eventId: normalizeEventId(data.eventId),
    eventName: clipText(data.eventName, 80) || GENERAL_EVENT_NAME,
    boothMode: clipText(data.boothMode, 20),
  };
}

function normalizeSession(body = {}) {
  const code = normalizeSessionCode(body.code);
  const photos = clipUrlList(body.photos, 24);
  const videos = uniqueUrls([
    ...clipUrlList(body.videos, 24),
    ...clipUrlList(body.fullVideos, 24),
  ]);
  const printUrl = clipText(body.printUrl, 500);
  const gifUrl = clipText(body.gifUrl, 500);
  const coverUrl = clipText(body.coverUrl, 500) || printUrl || gifUrl || photos[0] || '';
  return {
    code,
    sessionId: clipText(body.sessionId, 80),
    title: clipText(body.title, 80) || DEFAULT_BOOTH_NAME,
    createdAt: clipText(body.createdAt, 40) || new Date().toISOString(),
    photoCount: photos.length,
    videoCount: videos.length,
    coverUrl: /^https?:\/\//i.test(coverUrl) ? coverUrl : '',
    printUrl: /^https?:\/\//i.test(printUrl) ? printUrl : '',
    gifUrl: /^https?:\/\//i.test(gifUrl) ? gifUrl : '',
    photos,
    videos,
    galleryUrl: /^https?:\/\//i.test(clipText(body.galleryUrl, 500))
      ? clipText(body.galleryUrl, 500)
      : '',
    email: normalizeEmail(body.email),
    eventId: normalizeEventId(body.eventId),
    eventName: clipText(body.eventName, 80) || GENERAL_EVENT_NAME,
    boothMode: clipText(body.boothMode, 20),
  };
}

function isGifUrl(url) {
  return /\.gif(?:\?|$)/i.test(String(url || ''));
}

function dashboardCoverUrl(session, photos, printUrl) {
  const coverUrl = String(session.coverUrl || '').trim();
  if (coverUrl && !isGifUrl(coverUrl)) return coverUrl;
  return printUrl || photos[0] || '';
}

function mergeSessionMedia(session, r2Session) {
  const videos = uniqueUrls([...(session.videos || []), ...((r2Session && r2Session.videos) || [])]);
  const photos = session.photos?.length ? session.photos : (r2Session && r2Session.photos) || [];
  const printUrl = session.printUrl || (r2Session && r2Session.printUrl) || '';
  return {
    ...session,
    photos,
    videos,
    photoCount: photos.length,
    videoCount: videos.length,
    coverUrl: dashboardCoverUrl(
      {
        coverUrl: session.coverUrl || (r2Session && r2Session.coverUrl) || '',
      },
      photos,
      printUrl,
    ),
    printUrl,
    gifUrl: '',
    galleryUrl: session.galleryUrl || (r2Session && r2Session.galleryUrl) || '',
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

async function findBoothByFingerprint(db, fingerprint) {
  const snap = await db.collection(BOOTHS).where('fingerprint', '==', fingerprint).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

/**
 * POST /api/booths/register
 * Creates a Firebase booth id for this desktop machine.
 * Reuses the existing booth when this device fingerprint is already stored.
 */
async function register(req, res) {
  try {
    if (!requireFirebase(res)) return;

    const fingerprint = normalizeFingerprint(req.body?.fingerprint);
    if (!fingerprint) {
      return res.status(400).json({
        success: false,
        error: 'Device fingerprint is required.',
      });
    }

    const db = getFirestore(firebaseAdminApp);
    const token = crypto.randomBytes(32).toString('hex');
    const existing = await findBoothByFingerprint(db, fingerprint);

    if (existing) {
      await existing.ref.update({
        ...kioskFields(req.body),
        tokenHash: hashToken(token),
        fingerprint,
        device: FieldValue.delete(),
        lastSeenAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      const snap = await existing.ref.get();
      return res.json({
        success: true,
        data: {
          ...publicBooth(existing.id, snap.data()),
          token,
          reused: true,
        },
      });
    }

    if (req.body?.nameConfirmed !== true) {
      return res.status(409).json({
        success: false,
        code: 'BOOTH_NAME_REQUIRED',
        error: 'Enter a booth name before registration.',
      });
    }
    const name = normalizeName(req.body?.name);
    if (!name) return res.status(400).json({ success: false, error: 'Booth name is required.' });
    const ref = db.collection(BOOTHS).doc();

    const saved = await saveUniqueName(ref, {
      name,
      ...kioskFields(req.body),
      fingerprint,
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
    }, true);
    if (!saved) return duplicateName(res);

    const snap = await ref.get();
    return res.status(201).json({
      success: true,
      data: {
        ...publicBooth(ref.id, snap.data()),
        token,
        reused: false,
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
    if (!name) return res.status(400).json({ success: false, error: 'Booth name is required.' });
    const saved = await saveUniqueName(req.boothRef, {
      name,
      updatedAt: FieldValue.serverTimestamp(),
      lastSeenAt: FieldValue.serverTimestamp(),
    });
    if (!saved) return duplicateName(res);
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
 * Stores this machine's fingerprint on the booth document.
 */
async function updateDevice(req, res) {
  try {
    const fingerprint = normalizeFingerprint(req.body?.fingerprint);
    if (!fingerprint) {
      return res.status(400).json({
        success: false,
        error: 'Device fingerprint is required.',
      });
    }

    const db = getFirestore(firebaseAdminApp);
    const existing = await findBoothByFingerprint(db, fingerprint);
    if (existing && existing.id !== req.boothId) {
      return res.status(409).json({
        success: false,
        error: 'This device is already registered.',
        data: publicBooth(existing.id, existing.data()),
      });
    }

    await req.boothRef.update({
      fingerprint,
      ...kioskFields(req.body),
      device: FieldValue.delete(),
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
      error: error.message || 'Failed to update device fingerprint.',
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

/**
 * GET /api/booths
 * Lists registered photobooths for the signed-in dashboard.
 */
async function listBooths(req, res) {
  try {
    if (!requireFirebase(res)) return;
    const db = getFirestore(firebaseAdminApp);
    const snap = await db.collection(BOOTHS).get();
    const booths = (await Promise.all(snap.docs.map(async doc => {
      const booth = galleryBooth(doc.id, doc.data());
      try {
        booth.eventCount = await countBoothEvents(doc.ref);
        if (!booth.sessionCount) return booth;
        const recentSessions = await readBoothSessions(doc.ref);
        const recent = recentSessions.slice(0, 3);
        booth.recent = recent.map(item => mergeSessionMedia(item));
        booth.thumbnails = booth.recent.map(session => {
          return session.photos[0] || dashboardCoverUrl(session, [], session.printUrl);
        }).filter(url => url && !isGifUrl(url));
      } catch (error) {
        console.warn('Booth thumbnail unavailable:', error.message);
      }
      return booth;
    })))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id));
    return res.json({
      success: true,
      data: booths,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to load photobooths.',
    });
  }
}

/**
 * GET /api/booths/:boothId/sessions
 * Lists Firebase sessions for one photobooth.
 */
async function listBoothSessions(req, res) {
  try {
    if (!requireFirebase(res)) return;
    const boothId = clipText(req.params.boothId, 80);
    if (!boothId) {
      return res.status(400).json({
        success: false,
        error: 'Booth id is required.',
      });
    }

    const db = getFirestore(firebaseAdminApp);
    const boothRef = db.collection(BOOTHS).doc(boothId);
    const boothSnap = await boothRef.get();
    if (!boothSnap.exists) {
      return res.status(404).json({
        success: false,
        error: 'Booth was not found.',
      });
    }

    const eventId = clipText(req.params.eventId || req.query.event, 80);
    const stored = await readBoothSessions(boothRef, eventId || '');
    const preview = req.query.preview === '1';
    const [r2Media, urls] = preview ? [new Map(), null] : await Promise.all([
      readSessionMediaByCodes(stored.map(session => session.code)).catch(() => new Map()),
      require('../services/r2Sessions').galleryMedia(),
    ]);
    const sessions = stored
      .map((session) => mergeSessionMedia(session, r2Media.get(String(session.code || '').toLowerCase())))
      .map(session => urls ? availableMedia(session, urls) : session)
      .filter(session => session.printUrl || session.photos.length || session.videos.length)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    return res.json({
      success: true,
      data: sessions,
      booth: galleryBooth(boothSnap.id, boothSnap.data()),
      total: sessions.length,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to load booth sessions.',
    });
  }
}

async function writeBoothSession(boothRef, body, urls, options = {}) {
  const normalized = normalizeSession(body);
  if (!normalized.code) {
    const error = new Error('Session code is required.');
    error.status = 400;
    throw error;
  }
  let session = urls ? availableMedia(normalized, urls) : await verifyUpload(normalized);
  if (!urls && normalized.printUrl && !session.printUrl) {
    session = await verifyUpload(normalized);
  }
  if (!session.photos.length && !session.videos.length && !session.printUrl) {
    const error = new Error('No session photos, strip or videos found in R2.');
    error.status = 400;
    throw error;
  }
  if (options.requireOutput && !session.printUrl) {
    const error = new Error('Print output is required.');
    error.status = 400;
    throw error;
  }

  const copies = await findBoothSessionCopies(boothRef, session.code);
  const located = copies.find((copy) => copy.eventId !== GENERAL_EVENT_ID) || copies[0] || null;
  const resolved = resolveSessionEvent(body, located?.data);
  const eventId = resolved.eventId;
  const eventName = resolved.eventName;
  const boothMode = clipText(body.boothMode, 20) || clipText(located?.data?.boothMode, 20);
  const eventRef = boothRef.collection('events').doc(eventId);
  const ref = eventRef.collection('sessions').doc(session.code);
  const [existing, eventSnap] = await Promise.all([ref.get(), eventRef.get()]);
  const email = session.email
    || (existing.exists ? normalizeEmail(existing.data()?.email) : '')
    || normalizeEmail(located?.data?.email);
  const created = !existing.exists && !located;
  if (options.requireEmail && created && !email) {
    const error = new Error('Guest email is required.');
    error.status = 400;
    throw error;
  }
  await eventRef.set({
    name: eventName,
    ...(boothMode ? { mode: boothMode } : {}),
    updatedAt: FieldValue.serverTimestamp(),
    ...(eventSnap.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
  }, { merge: true });
  const priorSentAt = existing.exists
    ? existing.data()?.emailSentAt
    : located?.data?.emailSentAt;
  await ref.set({
    ...session,
    eventId,
    eventName,
    boothMode,
    email,
    ...(priorSentAt ? { emailSentAt: priorSentAt } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  });
  await removeSessionCopies(copies, ref.path);

  if (created) {
    await eventRef.update({
      sessionCount: FieldValue.increment(1),
      lastSessionAt: session.createdAt,
    });
    await boothRef.update({
      sessionCount: FieldValue.increment(1),
      lastSessionAt: session.createdAt,
      updatedAt: FieldValue.serverTimestamp(),
      lastSeenAt: FieldValue.serverTimestamp(),
    });
  } else {
    await eventRef.update({ lastSessionAt: session.createdAt });
    await boothRef.update({
      lastSessionAt: session.createdAt,
      lastSeenAt: FieldValue.serverTimestamp(),
    });
  }

  const snap = await ref.get();
  return publicSession(snap.id, snap.data());
}

async function deliverSessionEmail(boothRef, session, boothName) {
  const email = normalizeEmail(session?.email);
  const code = normalizeSessionCode(session?.code);
  if (!email || !code) {
    const error = new Error('Guest email is required.');
    error.status = 400;
    throw error;
  }

  const copies = await findBoothSessionCopies(boothRef, code);
  const located = copies.find((copy) => copy.ref) || copies[0] || null;
  if (located?.data?.emailSentAt) return;

  try {
    await sendSessionGalleryEmail({
      to: email,
      galleryUrl: session.galleryUrl,
      code,
      boothName,
    });
  } catch (error) {
    if (!error.status) error.status = 502;
    throw error;
  }

  const targets = copies.length ? copies : [];
  await Promise.all(targets.map((copy) => copy.ref.set({
    emailSentAt: FieldValue.serverTimestamp(),
  }, { merge: true })));
}

/**
 * PUT /api/booths/me/sessions
 * Stores one completed gallery session on this booth in Firebase.
 */
async function upsertSession(req, res) {
  try {
    const session = await writeBoothSession(req.boothRef, req.body || {}, null, {
      requireOutput: true,
      requireEmail: false,
    });
    if (session.email) {
      await deliverSessionEmail(req.boothRef, session, req.booth?.name);
    }
    return res.json({
      success: true,
      data: session,
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      success: false,
      error: error.message || 'Failed to save booth session.',
    });
  }
}

function sessionTimestamp(sessionId) {
  const match = String(sessionId || '').match(/(\d{10,})/);
  return match ? match[1] : '';
}

function matchBoothSession(session, sessionIds, shortCodes) {
  const keys = Array.isArray(session.keys) ? session.keys : [];
  for (const sessionId of sessionIds) {
    const stamp = sessionTimestamp(sessionId);
    if (!stamp) continue;
    if (keys.some((key) => String(key).includes(`nostalgia_${stamp}`))) {
      return { matched: true, sessionId };
    }
  }
  if (shortCodes.has(String(session.code || '').toLowerCase())) {
    return { matched: true, sessionId: '' };
  }
  return { matched: false, sessionId: '' };
}

function resolveSessionEvent(body = {}, existing = {}) {
  const incomingId = rawEventId(body.eventId);
  const incomingName = clipText(body.eventName, 80);
  const storedId = rawEventId(existing?.eventId);
  const storedName = clipText(existing?.eventName, 80);
  const eventId = incomingId || storedId || GENERAL_EVENT_ID;
  const eventName = incomingName
    || (eventId === storedId ? storedName : '')
    || (eventId === GENERAL_EVENT_ID ? GENERAL_EVENT_NAME : eventId);
  return { eventId, eventName };
}

async function findBoothSessionCopies(boothRef, code) {
  const copies = [];
  const eventsSnap = await boothRef.collection('events').get();
  for (const doc of eventsSnap.docs) {
    const snap = await doc.ref.collection('sessions').doc(code).get();
    if (snap.exists) copies.push({ ref: snap.ref, eventId: doc.id, data: snap.data(), legacy: false });
  }
  const legacy = await boothRef.collection('sessions').doc(code).get();
  if (legacy.exists) copies.push({ ref: legacy.ref, eventId: GENERAL_EVENT_ID, data: legacy.data(), legacy: true });
  return copies;
}

async function findBoothSession(boothRef, code) {
  const copies = await findBoothSessionCopies(boothRef, code);
  return copies[0] || null;
}

async function removeSessionCopies(copies, keepPath) {
  await Promise.all(copies
    .filter((copy) => copy.ref.path !== keepPath)
    .map((copy) => copy.ref.delete()));
}

async function countBoothEvents(boothRef) {
  const eventsSnap = await boothRef.collection('events').get();
  let count = eventsSnap.size;
  if (!eventsSnap.docs.some((doc) => doc.id === GENERAL_EVENT_ID)) {
    const legacy = await boothRef.collection('sessions').limit(1).get();
    if (!legacy.empty) count += 1;
  }
  return count;
}

async function readBoothSessions(boothRef, eventId = '') {
  const wanted = eventId ? normalizeEventId(eventId) : '';
  const eventsSnap = await boothRef.collection('events').get();
  const nested = (await Promise.all(eventsSnap.docs
    .filter((doc) => !wanted || doc.id === wanted)
    .map(async (doc) => {
      const snap = await doc.ref.collection('sessions').get();
      return snap.docs.map((item) => publicSession(item.id, {
        ...item.data(),
        eventId: doc.id,
        eventName: doc.data()?.name || item.data()?.eventName,
      }));
    }))).flat();
  const includeLegacy = !wanted || wanted === GENERAL_EVENT_ID;
  const legacySnap = includeLegacy ? await boothRef.collection('sessions').get() : { docs: [] };
  const seen = new Set(nested.map((session) => session.code));
  const legacy = legacySnap.docs
    .map((doc) => publicSession(doc.id, {
      ...doc.data(),
      eventId: doc.data()?.eventId || GENERAL_EVENT_ID,
      eventName: doc.data()?.eventName || GENERAL_EVENT_NAME,
    }))
    .filter((session) => !seen.has(session.code));
  return nested.concat(legacy)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

async function refreshBoothSessionCount(boothRef) {
  const sessions = await readBoothSessions(boothRef);
  await boothRef.update({
    sessionCount: sessions.length,
    lastSessionAt: sessions[0]?.createdAt || null,
    updatedAt: FieldValue.serverTimestamp(),
    lastSeenAt: FieldValue.serverTimestamp(),
  });
  return sessions.length;
}

/**
 * PUT /api/booths/me/sessions/sync-r2
 * Copies R2 gallery sessions that also exist on this booth into Firestore.
 */
async function syncSessionsFromR2(req, res) {
  try {
    const sessionIds = new Set(
      (Array.isArray(req.body?.sessionIds) ? req.body.sessionIds : [])
        .map((value) => clipText(value, 80))
        .filter(Boolean),
    );
    const shortCodes = new Set(
      (Array.isArray(req.body?.shortCodes) ? req.body.shortCodes : [])
        .map((value) => normalizeSessionCode(value))
        .filter(Boolean),
    );

    if (!sessionIds.size && !shortCodes.size) {
      return res.status(400).json({
        success: false,
        error: 'Local booth sessions are required.',
      });
    }

    const stream = req.body?.stream === true;
    const send = event => {
      if (stream && !res.writableEnded && !res.destroyed) res.write(JSON.stringify(event) + '\n');
    };
    if (stream) {
      res.set({ 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
    }
    const saved = [];
    let checked = 0;
    const skipped = [];
    const failed = [];
    await syncGalleryCodes(shortCodes, async (code, session, failure) => {
      if (res.destroyed || res.writableEnded) return;
      try {
        if (failure) throw failure;
        if (!session) {
          skipped.push(code);
          send({ skipped: code });
          return;
        }
        const match = matchBoothSession(session, sessionIds, shortCodes);
        const assignment = findSessionAssignment(req.body?.assignments, match.sessionId, session.code);
        const record = await writeBoothSession(req.boothRef, {
          ...session,
          sessionId: match.sessionId || assignment?.sessionId || '',
          ...(assignment || {}),
          email: assignment?.email || session.email || '',
        });
        saved.push(record);
        send({ session: { code: record.code, sessionId: record.sessionId } });
      } catch (error) {
        if (error.status === 400) {
          skipped.push(code);
          send({ skipped: code });
        } else {
          failed.push(code);
          send({ failed: code });
        }
      } finally {
        send({ checked: ++checked, count: shortCodes.size });
      }
    });

    const total = await refreshBoothSessionCount(req.boothRef);
    if (stream) {
      send({ done: true, total });
      return res.end();
    }
    return res.json({
      success: true,
      data: saved,
      matched: saved.length,
      total,
      r2Total: shortCodes.size,
      skipped,
      failed,
    });
  } catch (error) {
    if (res.headersSent) return res.end('{"error":"Session sync failed"}\n');
    return res.status(error.status || 500).json({
      success: false,
      error: error.message || 'Failed to sync booth sessions from R2.',
    });
  }
}

/**
 * PUT /api/booths/me/sessions/sync
 * Writes this booth's completed sessions to Firebase.
 */
async function syncSessions(req, res) {
  try {
    const incoming = Array.isArray(req.body?.sessions) ? req.body.sessions.slice(0, 80) : [];
    const urls = await mediaInventory();
    const saved = [];
    for (const item of incoming) {
      try {
        saved.push(await writeBoothSession(req.boothRef, item || {}, urls));
      } catch (error) {
        if (error.status === 400) continue;
        throw error;
      }
    }
    return res.json({
      success: true,
      data: saved,
      total: saved.length,
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      success: false,
      error: error.message || 'Failed to sync booth sessions.',
    });
  }
}

// Read only this booth's saved identities, without listing R2 or loading media.
async function listSyncedSessions(req, res) {
  try {
    const sessions = await readBoothSessions(req.boothRef);
    const data = sessions.map(session => ({
      code: session.code,
      sessionId: session.sessionId || '',
    }));
    res.set('Cache-Control', 'no-store').json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: 'Failed to check saved booth sessions.' });
  }
}

/**
 * GET /api/booths/:boothId/events
 * Lists this booth's events, including General for older flat sessions.
 */
async function listBoothEvents(req, res) {
  try {
    if (!requireFirebase(res)) return;
    const boothId = clipText(req.params.boothId, 80);
    if (!boothId) {
      return res.status(400).json({ success: false, error: 'Booth id is required.' });
    }
    const db = getFirestore(firebaseAdminApp);
    const boothRef = db.collection(BOOTHS).doc(boothId);
    const boothSnap = await boothRef.get();
    if (!boothSnap.exists) {
      return res.status(404).json({ success: false, error: 'Booth was not found.' });
    }

    const events = await readBoothEvents(boothRef);
    return res.json({
      success: true,
      data: events,
      booth: galleryBooth(boothSnap.id, boothSnap.data()),
      total: events.length,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to load booth events.',
    });
  }
}

async function readBoothEvents(boothRef) {
  const [eventsSnap, sessions] = await Promise.all([
    boothRef.collection('events').get(),
    readBoothSessions(boothRef),
  ]);
  const byId = new Map();
  for (const doc of eventsSnap.docs) {
    byId.set(doc.id, {
      ...publicEvent(doc.id, doc.data()),
      sessionCount: 0,
      lastSessionAt: isoTime(doc.data()?.lastSessionAt),
      thumbnails: [],
    });
  }
  for (const session of sessions) {
    const id = normalizeEventId(session.eventId);
    if (!byId.has(id)) {
      byId.set(id, {
        ...publicEvent(id, { name: session.eventName }),
        sessionCount: 0,
        lastSessionAt: '',
        thumbnails: [],
      });
    }
    const event = byId.get(id);
    event.sessionCount += 1;
    if (!event.lastSessionAt || String(session.createdAt || '') > String(event.lastSessionAt || '')) {
      event.lastSessionAt = session.createdAt || event.lastSessionAt;
    }
    const cover = [session.coverUrl, session.printUrl, ...(session.photos || [])]
      .find((url) => url && !isGifUrl(url));
    if (cover && event.thumbnails.length < 3 && !event.thumbnails.includes(cover)) {
      event.thumbnails.push(cover);
    }
  }
  return [...byId.values()]
    .filter((event) => event.sessionCount > 0 || event.id !== GENERAL_EVENT_ID)
    .sort((a, b) => String(b.lastSessionAt || b.date || '').localeCompare(String(a.lastSessionAt || a.date || ''))
      || a.name.localeCompare(b.name));
}

/**
 * PUT /api/booths/me/events
 * Saves this booth's gallery events under the booth document.
 */
async function syncEvents(req, res) {
  try {
    const incoming = Array.isArray(req.body?.events) ? req.body.events.slice(0, 200) : [];
    const saved = [];
    for (const item of incoming) {
      const id = rawEventId(item?.id);
      const name = clipText(item?.name, 80);
      if (!id || !name || id === GENERAL_EVENT_ID) continue;
      const eventRef = req.boothRef.collection('events').doc(id);
      const existing = await eventRef.get();
      await eventRef.set({
        name,
        description: clipText(item?.description, 240),
        date: clipText(item?.date, 20),
        mode: clipText(item?.mode, 20),
        updatedAt: clipText(item?.updatedAt, 40) || new Date().toISOString(),
        ...(existing.exists ? {} : {
          createdAt: clipText(item?.createdAt, 40) || new Date().toISOString(),
          sessionCount: 0,
        }),
      }, { merge: true });
      const snap = await eventRef.get();
      saved.push(publicEvent(snap.id, snap.data()));
    }
    return res.json({ success: true, data: saved, total: saved.length });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to save booth events.',
    });
  }
}

function findSessionAssignment(assignments, sessionId, code) {
  const list = Array.isArray(assignments) ? assignments : [];
  const wantedCode = normalizeSessionCode(code);
  const wantedId = clipText(sessionId, 80);
  return list.find((item) =>
    (wantedId && clipText(item?.sessionId, 80) === wantedId)
    || (wantedCode && normalizeSessionCode(item?.code) === wantedCode),
  ) || null;
}

/**
 * PUT /api/booths/me/sessions/assign
 * Moves already saved sessions into the local event they match.
 */
async function assignSessions(req, res) {
  try {
    const incoming = Array.isArray(req.body?.assignments) ? req.body.assignments.slice(0, 200) : [];
    const saved = [];
    for (const item of incoming) {
      const code = normalizeSessionCode(item?.code);
      const eventId = rawEventId(item?.eventId);
      if (!code || !eventId || eventId === GENERAL_EVENT_ID) continue;
      const copies = await findBoothSessionCopies(req.boothRef, code);
      if (!copies.length) continue;
      const source = copies.find((copy) => copy.eventId === eventId) || copies[0];
      const eventName = clipText(item?.eventName, 80) || source.data?.eventName || eventId;
      const boothMode = clipText(item?.boothMode, 20) || clipText(source.data?.boothMode, 20);
      const eventRef = req.boothRef.collection('events').doc(eventId);
      const target = eventRef.collection('sessions').doc(code);
      await eventRef.set({
        name: eventName,
        ...(boothMode ? { mode: boothMode } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await target.set({
        ...source.data,
        code,
        sessionId: clipText(item?.sessionId, 80) || source.data?.sessionId || '',
        eventId,
        eventName,
        boothMode,
        email: normalizeEmail(item?.email) || normalizeEmail(source.data?.email),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      await removeSessionCopies(copies, target.path);
      saved.push({ code, sessionId: clipText(item?.sessionId, 80) || source.data?.sessionId || '', eventId });
    }
    await refreshBoothSessionCount(req.boothRef);
    return res.json({ success: true, data: saved, total: saved.length });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to assign booth sessions.',
    });
  }
}

module.exports = {
  listSyncedSessions,
  register,
  getMe,
  updateMe,
  updateDevice,
  updateUploadStatus,
  listBooths,
  listBoothEvents,
  listBoothSessions,
  upsertSession,
  syncEvents,
  syncSessions,
  syncSessionsFromR2,
  assignSessions,
  hashToken,
};
