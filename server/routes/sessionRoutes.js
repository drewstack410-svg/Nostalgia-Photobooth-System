/**
 * Session routes
 * Mounted at /api/sessions
 */

const express = require('express');
const router = express.Router();
const sessionController = require('../controllers/sessionController');
const requireAuth = require('../middleware/requireAuth');

router.get('/', requireAuth, sessionController.getAll);

module.exports = router;
