/**
 * Require a valid Firebase ID token on incoming requests.
 */

const { getAuth } = require('firebase-admin/auth');
const { firebaseAdminApp } = require('../config/firebaseAdmin');

async function requireAuth(req, res, next) {
  if (!firebaseAdminApp) {
    return res.status(503).json({
      success: false,
      error: 'Firebase Admin is not configured.',
    });
  }

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required.',
    });
  }

  try {
    req.auth = await getAuth(firebaseAdminApp).verifyIdToken(token);
    return next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      error: 'Invalid or expired token.',
    });
  }
}

module.exports = requireAuth;
