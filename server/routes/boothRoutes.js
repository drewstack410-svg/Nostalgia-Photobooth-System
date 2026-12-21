/**
 * Booth routes
 * Mounted at /api/booths
 */

const express = require('express');
const router = express.Router();
const boothController = require('../controllers/boothController');
const requireBooth = require('../middleware/requireBooth');

router.post('/register', boothController.register);
router.get('/me', requireBooth, boothController.getMe);
router.patch('/me', requireBooth, boothController.updateMe);
router.put('/me/device', requireBooth, boothController.updateDevice);
router.put('/me/upload-status', requireBooth, boothController.updateUploadStatus);

module.exports = router;
