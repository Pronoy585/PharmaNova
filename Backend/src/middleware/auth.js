const jwt = require('jsonwebtoken');
const env = require('../config/env');
const ApiError = require('../utils/ApiError');
const { asyncHandler } = require('../utils/helpers');
const { hasPermission } = require('../utils/permissions');
const User = require('../models/User');

const COOKIE_NAME = 'pms_token';

// Tokens embed the password "version" so changing/resetting a password invalidates every older token exactly.
const pwdVersion = (user) => (user.passwordChangedAt ? user.passwordChangedAt.getTime() : 0);

function signToken(user) {
  return jwt.sign({ sub: String(user._id), pv: pwdVersion(user) }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    maxAge: 24 * 60 * 60 * 1000,
    path: '/',
  };
}

function setAuthCookie(res, token) {
  res.cookie(COOKIE_NAME, token, cookieOptions());
}

function clearAuthCookie(res) {
  const { maxAge, ...opts } = cookieOptions();
  res.clearCookie(COOKIE_NAME, opts);
}

function extractToken(req) {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) return header.slice(7);
  return req.cookies && req.cookies[COOKIE_NAME];
}

/** Verifies the JWT, loads the user + role and attaches req.user / req.permissions. */
const protect = asyncHandler(async (req, _res, next) => {
  const token = extractToken(req);
  if (!token) throw ApiError.unauthorized('Please log in to continue');

  let payload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET);
  } catch (err) {
    throw ApiError.unauthorized(err.name === 'TokenExpiredError' ? 'Session expired, please log in again' : 'Invalid session');
  }

  const user = await User.findById(payload.sub).populate('role');
  if (!user) throw ApiError.unauthorized('Account no longer exists');
  if (!user.isActive) throw ApiError.forbidden('Your account has been deactivated');
  if ((payload.pv || 0) !== pwdVersion(user)) {
    throw ApiError.unauthorized('Password was changed, please log in again');
  }

  req.user = user;
  req.permissions = (user.role && user.role.permissions) || [];
  next();
});

/** Like protect, but never fails: attaches req.user when a valid token is present (used by logout for auditing). */
const softProtect = async (req, _res, next) => {
  try {
    const token = extractToken(req);
    if (token) {
      const payload = jwt.verify(token, env.JWT_SECRET);
      const user = await User.findById(payload.sub).populate('role');
      if (user && user.isActive && (payload.pv || 0) === pwdVersion(user)) { req.user = user; req.permissions = (user.role && user.role.permissions) || []; }
    }
  } catch (_) { /* ignore: logout must always succeed */ }
  next();
};

/** Requires at least ONE of the listed permissions. */
const authorize = (...required) => (req, _res, next) => {
  if (!req.user) return next(ApiError.unauthorized());
  const allowed = required.some((p) => hasPermission(req.permissions, p));
  if (!allowed) return next(ApiError.forbidden());
  next();
};

const can = (req, permission) => hasPermission(req.permissions || [], permission);

module.exports = { protect, softProtect, authorize, can, signToken, setAuthCookie, clearAuthCookie, COOKIE_NAME };
