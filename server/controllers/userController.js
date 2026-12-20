/**
 * User controller
 * Handles HTTP logic for user routes
 */

const { getFirestore } = require('firebase-admin/firestore');
const { firebaseAdminApp } = require('../config/firebaseAdmin');
const userModel = require('../models/user');

function formatProfile(id, data = {}) {
  return {
    id,
    email: data.email || '',
    firstName: data.firstName || '',
    middleName: data.middleName || '',
    lastName: data.lastName || '',
    role: data.role || '',
  };
}

/**
 * GET /api/users/me - Current signed-in user profile from Firestore
 */
async function getMe(req, res) {
  try {
    if (!firebaseAdminApp) {
      return res.status(503).json({
        success: false,
        error: 'Firebase Admin is not configured.',
      });
    }

    const db = getFirestore(firebaseAdminApp);
    const uid = req.auth.uid;
    let snap = await db.collection('users').doc(uid).get();

    if (!snap.exists && req.auth.email) {
      const matches = await db
        .collection('users')
        .where('email', '==', req.auth.email)
        .limit(1)
        .get();
      snap = matches.docs[0];
    }

    if (!snap || !snap.exists) {
      return res.status(404).json({
        success: false,
        error: 'User profile not found.',
      });
    }

    return res.json({
      success: true,
      data: formatProfile(snap.id, snap.data()),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}

/**
 * GET /api/users - List all users
 */
function getAll(req, res) {
  try {
    const users = userModel.findAll();
    res.json({ success: true, data: users });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}

/**
 * GET /api/users/:id - Get one user by ID
 */
function getById(req, res) {
  try {
    const user = userModel.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    res.json({ success: true, data: user });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}

/**
 * POST /api/users - Create a user
 */
function create(req, res) {
  try {
    const { email, displayName, uid } = req.body;
    if (!email) {
      return res.status(400).json({ success: false, error: 'Email is required' });
    }
    const existing = userModel.findByEmail(email);
    if (existing) {
      return res.status(409).json({ success: false, error: 'User with this email already exists' });
    }
    const user = userModel.add({ email, displayName, uid });
    res.status(201).json({ success: true, data: user });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}

/**
 * PUT /api/users/:id - Update a user
 */
function update(req, res) {
  try {
    const user = userModel.update(req.params.id, req.body);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    res.json({ success: true, data: user });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}

/**
 * DELETE /api/users/:id - Delete a user
 */
function remove(req, res) {
  try {
    const deleted = userModel.remove(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    res.json({ success: true, message: 'User deleted' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}

module.exports = {
  getAll,
  getById,
  getMe,
  create,
  update,
  remove,
};
