const rateLimit = require('express-rate-limit');
const env = require('../config/env');

const json429 = (message) => (_req, res) => res.status(429).json({ success: false, message });

const skip = () => env.isTest;

const apiLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false, skip,
  handler: json429('Too many requests, please slow down.'),
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: env.isProd ? 20 : 100, standardHeaders: true, legacyHeaders: false, skip,
  handler: json429('Too many attempts. Please try again in a few minutes.'),
});

module.exports = { apiLimiter, authLimiter };
