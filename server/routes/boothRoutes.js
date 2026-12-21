/**
 * Booth routes
 * Mounted at /api/booths
 */

const express = require('express');
const router = express.Router();
const boothController = require('../controllers/boothController');
const requireBooth = require('../middleware/requireBooth');
const requireAuth = require('../middleware/requireAuth');

router.post('/register', boothController.register);
router.get('/', requireAuth, boothController.listBooths);
router.get('/me', requireBooth, boothController.getMe);
router.patch('/me', requireBooth, boothController.updateMe);
router.put('/me/device', requireBooth, boothController.updateDevice);
router.put('/me/upload-status', requireBooth, boothController.updateUploadStatus);
router.put('/me/sessions/sync', requireBooth, boothController.syncSessions);
router.put('/me/sessions/sync-r2', requireBooth, boothController.syncSessionsFromR2);
router.get('/me/sessions', requireBooth, boothController.listSyncedSessions);
router.put('/me/sessions', requireBooth, boothController.upsertSession);
router.put('/me/sessions/assign', requireBooth, boothController.assignSessions);
router.put('/me/events', requireBooth, boothController.syncEvents);
router.get('/:boothId/events', requireAuth, boothController.listBoothEvents);
router.get('/:boothId/events/:eventId/sessions', requireAuth, boothController.listBoothSessions);
router.get('/:boothId/sessions', requireAuth, boothController.listBoothSessions);

module.exports = router;
