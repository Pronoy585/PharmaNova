const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const User = require('../models/User');
const Role = require('../models/Role');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created } = require('../utils/helpers');
const { signToken, setAuthCookie, clearAuthCookie } = require('../middleware/auth');
const { logActivity } = require('../utils/activity');
const { sendMail } = require('../utils/mailer');
const { ROLE_NAMES } = require('../utils/permissions');

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const userPayload = (u) => ({
  id: u._id,
  name: u.name,
  email: u.email,
  phone: u.phone,
  avatar: u.avatar,
  isActive: u.isActive,
  lastLogin: u.lastLogin,
  role: u.role && { id: u.role._id, name: u.role.name },
  permissions: (u.role && u.role.permissions) || [],
});

exports.userPayload = userPayload;

exports.register = asyncHandler(async (req, res) => {
  if (!env.ALLOW_PUBLIC_REGISTRATION) throw ApiError.forbidden('Public registration is disabled. Ask an administrator for an account.');
  const { name, password, phone } = req.body;
  const emailAddress = String(req.body.email || '').trim().toLowerCase();
  if (await User.exists({ email: emailAddress })) throw ApiError.conflict('An account with this email already exists');

  // Create as Cashier first, then atomically claim the one-time bootstrap.
  // This avoids granting two concurrent sign-ups Super Admin and avoids leaving
  // a stale claim behind if a duplicate-email insert loses a race.
  const hadNoUsers = (await User.countDocuments()) === 0;
  const cashierRole = await Role.findOne({ name: ROLE_NAMES.CASHIER });
  const superRole = await Role.findOne({ name: ROLE_NAMES.SUPER_ADMIN });
  if (!cashierRole || !superRole) throw ApiError.unprocessable('System roles are not initialised. Run the seed script first.');

  const user = await User.create({
    name, email: emailAddress, password, phone, role: cashierRole._id, lastLogin: new Date(),
  });

  if (hadNoUsers) {
    try {
      await mongoose.connection.collection('system_bootstrap').insertOne({
        _id: 'first-super-admin',
        claimedAt: new Date(),
        userId: user._id,
      });
      user.role = superRole._id;
      await user.save();
    } catch (err) {
      // A duplicate key means another simultaneous registration won the claim.
      if (err.code !== 11000) throw err;
    }
  }
  await user.populate('role');
  const token = signToken(user);
  setAuthCookie(res, token);
  await logActivity(req, { action: 'register', entity: 'User', entityId: user._id, description: `${user.email} registered`, user });
  return created(res, { user: userPayload(user), token }, 'Registration successful');
});

exports.login = asyncHandler(async (req, res) => {
  const { password } = req.body;
  const email = String(req.body.email || '').trim().toLowerCase();
  const user = await User.findOne({ email }).select('+password').populate('role');
  const valid = await bcrypt.compare(password, user ? user.password : DUMMY_HASH); // constant-ish time
  if (!user || !valid) {
    await logActivity(req, { action: 'login_failed', entity: 'User', description: `Failed login for ${email}` });
    throw ApiError.unauthorized('Invalid email or password');
  }
  if (!user.isActive) throw ApiError.forbidden('Your account has been deactivated. Contact an administrator.');

  user.lastLogin = new Date();
  await User.updateOne({ _id: user._id }, { lastLogin: user.lastLogin });
  const token = signToken(user);
  setAuthCookie(res, token);
  await logActivity(req, { action: 'login', entity: 'User', entityId: user._id, description: `${user.email} logged in`, user });
  return ok(res, { user: userPayload(user), token }, 'Login successful');
});

exports.logout = asyncHandler(async (req, res) => {
  clearAuthCookie(res);
  if (req.user) await logActivity(req, { action: 'logout', entity: 'User', entityId: req.user._id, description: `${req.user.email} logged out` });
  return ok(res, null, 'Logged out');
});

exports.me = asyncHandler(async (req, res) => ok(res, { user: userPayload(req.user) }));

exports.updateProfile = asyncHandler(async (req, res) => {
  const { name, phone, avatar } = req.body;
  if (name !== undefined) req.user.name = name;
  if (phone !== undefined) req.user.phone = phone;
  if (avatar !== undefined) req.user.avatar = avatar;
  await req.user.save();
  await logActivity(req, { action: 'update', entity: 'User', entityId: req.user._id, description: 'Updated own profile' });
  return ok(res, { user: userPayload(req.user) }, 'Profile updated');
});

exports.changePassword = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select('+password').populate('role');
  if (!(await user.comparePassword(req.body.currentPassword))) throw ApiError.unprocessable('Current password is incorrect');
  if (req.body.currentPassword === req.body.newPassword) throw ApiError.unprocessable('New password must differ from the current one');
  user.password = req.body.newPassword;
  await user.save();
  const token = signToken(user); // carries the new password version; all older tokens stop working
  setAuthCookie(res, token);
  await logActivity(req, { action: 'password_change', entity: 'User', entityId: user._id, description: 'Changed own password' });
  return ok(res, { token }, 'Password changed');
});

exports.forgotPassword = asyncHandler(async (req, res) => {
  const generic = 'If an account exists for that email, a reset link has been sent.';
  const user = await User.findOne({ email: req.body.email });
  const data = {};
  if (user && user.isActive) {
    const token = user.createPasswordResetToken();
    await user.save({ validateBeforeSave: false });
    const link = `${env.CLIENT_URL[0]}/reset-password?token=${token}`;
    const sent = await sendMail({
      to: user.email,
      subject: 'Reset your password',
      text: `Hi ${user.name},\n\nUse this link to reset your password (valid for 30 minutes):\n${link}\n\nIf you did not request this, ignore this email.`,
    });
    await logActivity(req, { action: 'password_reset_requested', entity: 'User', entityId: user._id, description: `Reset requested for ${user.email}`, user });
    // Outside production and without SMTP the link is returned so the flow can be completed locally.
    if (!sent && !env.isProd) data.devResetLink = link;
  }
  return ok(res, data, generic);
});

exports.resetPassword = asyncHandler(async (req, res) => {
  const hashed = crypto.createHash('sha256').update(req.body.token).digest('hex');
  const user = await User.findOne({ passwordResetToken: hashed, passwordResetExpires: { $gt: new Date() } })
    .select('+passwordResetToken +passwordResetExpires');
  if (!user) throw ApiError.badRequest('Reset link is invalid or has expired');
  user.password = req.body.password;
  user.passwordResetToken = undefined;
  user.passwordResetExpires = undefined;
  await user.save();
  await logActivity(req, { action: 'password_reset', entity: 'User', entityId: user._id, description: 'Password reset via email link', user });
  return ok(res, null, 'Password has been reset. You can now log in.');
});
