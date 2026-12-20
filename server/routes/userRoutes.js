/**
 * User routes
 * Mounted at /api/users
 */

const express = require('express');
const router = express.Router();
const userController = require('../controllers/userController');
const requireAuth = require('../middleware/requireAuth');

router.get('/', userController.getAll);
router.get('/me', requireAuth, userController.getMe);
router.get('/:id', userController.getById);
router.post('/', userController.create);
router.put('/:id', userController.update);
router.delete('/:id', userController.remove);

module.exports = router;
