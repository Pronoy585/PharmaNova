
require('dotenv').config();

const isProd = process.env.NODE_ENV === 'production';

const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  isProd,
  isTest: process.env.NODE_ENV === 'test',

  PORT: Number(process.env.PORT) || 5000,

  // MongoDB Atlas Connection
  MONGODB_URI: process.env.MONGODB_URI,

  // JWT Authentication
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '1d',

  // Frontend URLs
  CLIENT_URL: [
    ...(process.env.CLIENT_URL || 'mongodb+srv://pronoypaul3585_db_user:yJX2TtXQl5HorZBY@cluster0.ia7r4om.mongodb.net/')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),

    ...(!isProd ? [
      'http://localhost:5173',
      'http://localhost:5174',
      'http://127.0.0.1:5173',
      'http://127.0.0.1:5174'
    ] : [])
  ].filter((origin, index, all) => all.indexOf(origin) === index),

  // Cookie Settings
  COOKIE_SAMESITE: process.env.COOKIE_SAMESITE || 'lax',
  COOKIE_SECURE: process.env.COOKIE_SECURE === 'true' || isProd,

  // Registration
  ALLOW_PUBLIC_REGISTRATION:
    process.env.ALLOW_PUBLIC_REGISTRATION !== 'false',

  // SMTP Settings
  SMTP: {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.MAIL_FROM || 'PharmaNova <no-reply@pharmanova.local>'
  }
};

// Validate required environment variables
if (!env.MONGODB_URI) {
  throw new Error('MONGODB_URI is missing in .env file');
}

if (!env.JWT_SECRET || env.JWT_SECRET.length < 16) {
  if (isProd) {
    throw new Error('JWT_SECRET must be set (16+ characters) in production');
  }

  env.JWT_SECRET = require('crypto')
    .randomBytes(32)
    .toString('hex');

  if (!env.isTest) {
    console.warn('[env] Using temporary development JWT_SECRET');
  }
}

module.exports = env;
