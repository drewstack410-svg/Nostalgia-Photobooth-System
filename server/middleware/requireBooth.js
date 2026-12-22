/**
 * Require a registered desktop booth token.
 */

const { getFirestore } = require('firebase-admin/firestore');
const { firebaseAdminApp } = require('../config/firebaseAdmin');
const { hashToken } = require('../controllers/boothController');

async function requireBooth(req, res, next) {
  if (!firebaseAdminApp) {
    return res.status(503).json({
      success: false,
      error: 'Firebase Admin is not configured.',
    });
  }

  const boothId = String(req.headers['x-booth-id'] || '').trim();
  const token = String(req.headers['x-booth-token'] || '').trim();

  if (!boothId || !token) {
    return res.status(401).json({
      success: false,
      error: 'Booth authentication required.',
    });
  }

  try {
    const ref = getFirestore(firebaseAdminApp).collection('booths').doc(boothId);
    const snap = await ref.get();
    if (!snap.exists) {
      return res.status(401).json({
        success: false,
        error: 'Booth is not registered.',
      });
    }

    const stored = String(snap.data()?.tokenHash || '');
    const incoming = hashToken(token);
    if (
      stored.length !== incoming.length ||
      !require('crypto').timingSafeEqual(Buffer.from(stored), Buffer.from(incoming))
    ) {
      return res.status(401).json({
        success: false,
        error: 'Invalid booth token.',
      });
    }

    req.boothRef = ref;
    req.boothId = boothId;
    req.booth = snap.data() || {};
    return next();
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to authenticate booth.',
    });
  }
}

module.exports = requireBooth;
