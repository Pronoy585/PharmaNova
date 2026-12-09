const router = require('express').Router();
const c = require('../controllers/authController');
const v = require('../validators');
const validate = require('../middleware/validate');
const { protect, softProtect } = require('../middleware/auth');
const { authLimiter } = require('../middleware/security');

router.post('/register', authLimiter, validate({ body: v.register }), c.register);
router.post('/login', authLimiter, validate({ body: v.login }), c.login);
router.post('/logout', softProtect, c.logout);
router.post('/forgot-password', authLimiter, validate({ body: v.forgot }), c.forgotPassword);
router.post('/reset-password', authLimiter, validate({ body: v.reset }), c.resetPassword);

router.get('/me', protect, c.me);
router.patch('/profile', protect, validate({ body: v.updateProfile }), c.updateProfile);
router.patch('/change-password', protect, validate({ body: v.changePassword }), c.changePassword);

module.exports = router;
