const User = require('../models/User');
const Role = require('../models/Role');
const ActivityLog = require('../models/ActivityLog');
const Permission = require('../models/Permission');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created, parsePagination, pageMeta, escapeRegex, parseSort } = require('../utils/helpers');
const { logActivity } = require('../utils/activity');
const { ROLE_NAMES, ALL_PERMISSIONS } = require('../utils/permissions');

const isSuper = (u) => u.role && u.role.name === ROLE_NAMES.SUPER_ADMIN;

async function assertCanManage(actor, target) {
  if (isSuper(target) && !isSuper(actor)) throw ApiError.forbidden('Only a Super Admin can manage Super Admin accounts');
}

async function assertRoleAssignable(actor, roleId) {
  const role = await Role.findById(roleId);
  if (!role) throw ApiError.unprocessable('Role not found');
  if (role.name === ROLE_NAMES.SUPER_ADMIN && !isSuper(actor)) throw ApiError.forbidden('Only a Super Admin can assign the Super Admin role');
  return role;
}

async function otherActiveSuperAdmins(excludeId) {
  const role = await Role.findOne({ name: ROLE_NAMES.SUPER_ADMIN });
  return User.countDocuments({ role: role._id, isActive: true, _id: { $ne: excludeId } });
}

exports.list = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q);
  const filter = {};
  if (q.search) { const rx = new RegExp(escapeRegex(q.search), 'i'); filter.$or = [{ name: rx }, { email: rx }]; }
  if (q.role) filter.role = q.role;
  if (q.status === 'active') filter.isActive = true;
  if (q.status === 'inactive') filter.isActive = false;
  const sort = parseSort(q.sort, ['name', 'email', 'createdAt', 'lastLogin']);
  const [items, total] = await Promise.all([
    User.find(filter).populate('role', 'name').sort(sort).skip(skip).limit(limit),
    User.countDocuments(filter),
  ]);
  return ok(res, items, 'OK', 200, pageMeta(page, limit, total));
});

exports.get = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).populate('role', 'name');
  if (!user) throw ApiError.notFound('User not found');
  return ok(res, user);
});

exports.create = asyncHandler(async (req, res) => {
  const { name, email, password, roleId, phone, isActive } = req.body;
  await assertRoleAssignable(req.user, roleId);
  if (await User.exists({ email })) throw ApiError.conflict('An account with this email already exists');
  const user = await User.create({ name, email, password, phone, role: roleId, isActive: isActive !== false });
  await user.populate('role', 'name');
  await logActivity(req, { action: 'create', entity: 'User', entityId: user._id, description: `Created user ${user.email} (${user.role.name})` });
  return created(res, user, 'User created');
});

exports.update = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).populate('role');
  if (!user) throw ApiError.notFound('User not found');
  await assertCanManage(req.user, user);
  const { name, email, roleId, phone, isActive, password } = req.body;

  const isSelf = String(user._id) === String(req.user._id);
  if (isSelf && (isActive === false || (roleId && String(roleId) !== String(user.role._id)))) {
    throw ApiError.unprocessable('You cannot deactivate yourself or change your own role');
  }
  if (isSuper(user) && (isActive === false || (roleId && String(roleId) !== String(user.role._id)))) {
    if ((await otherActiveSuperAdmins(user._id)) === 0) throw ApiError.unprocessable('At least one active Super Admin is required');
  }
  if (roleId) await assertRoleAssignable(req.user, roleId);
  if (email && email !== user.email && (await User.exists({ email, _id: { $ne: user._id } }))) throw ApiError.conflict('An account with this email already exists');

  if (name !== undefined) user.name = name;
  if (email !== undefined) user.email = email;
  if (phone !== undefined) user.phone = phone;
  if (roleId) user.role = roleId;
  if (isActive !== undefined) user.isActive = isActive;
  if (password) user.password = password;
  await user.save();
  await user.populate('role', 'name');
  await logActivity(req, { action: 'update', entity: 'User', entityId: user._id, description: `Updated user ${user.email}`, meta: { fields: Object.keys(req.body).filter((k) => k !== 'password') } });
  return ok(res, user, 'User updated');
});

exports.remove = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).populate('role');
  if (!user) throw ApiError.notFound('User not found');
  if (String(user._id) === String(req.user._id)) throw ApiError.unprocessable('You cannot delete your own account');
  await assertCanManage(req.user, user);
  if (isSuper(user) && (await otherActiveSuperAdmins(user._id)) === 0) throw ApiError.unprocessable('At least one active Super Admin is required');
  await user.deleteOne();
  await logActivity(req, { action: 'delete', entity: 'User', entityId: user._id, description: `Deleted user ${user.email}` });
  return ok(res, null, 'User deleted');
});

/* -------------------------------- roles -------------------------------- */
exports.roles = asyncHandler(async (_req, res) => {
  const roles = await Role.find().sort({ createdAt: 1 }).lean();
  const counts = await User.aggregate([{ $group: { _id: '$role', n: { $sum: 1 } } }]);
  const map = new Map(counts.map((c) => [String(c._id), c.n]));
  return ok(res, roles.map((r) => ({ ...r, userCount: map.get(String(r._id)) || 0 })));
});

exports.permissionCatalogue = asyncHandler(async (_req, res) => {
  const perms = await Permission.find().sort({ resource: 1, action: 1 }).lean();
  return ok(res, perms);
});

exports.updateRole = asyncHandler(async (req, res) => {
  const role = await Role.findById(req.params.id);
  if (!role) throw ApiError.notFound('Role not found');
  if (role.name === ROLE_NAMES.SUPER_ADMIN) throw ApiError.forbidden('The Super Admin role cannot be modified');
  const invalid = req.body.permissions.filter((p) => !ALL_PERMISSIONS.includes(p));
  if (invalid.length) throw ApiError.unprocessable(`Unknown permissions: ${invalid.join(', ')}`);
  // roles:manage is reserved for Super Admin so admins cannot escalate themselves
  if (req.body.permissions.includes('roles:manage')) throw ApiError.unprocessable('roles:manage is reserved for the Super Admin');
  role.permissions = [...new Set(req.body.permissions)];
  if (req.body.description !== undefined) role.description = req.body.description;
  await role.save();
  await logActivity(req, { action: 'update', entity: 'Role', entityId: role._id, description: `Updated permissions of role ${role.name}`, meta: { permissions: role.permissions.length } });
  return ok(res, role, 'Role updated');
});

/* ----------------------------- activity logs --------------------------- */
exports.activityLogs = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q, { defaultLimit: 20 });
  const filter = {};
  if (q.user) filter.user = q.user;
  if (q.action) filter.action = q.action;
  if (q.entity) filter.entity = q.entity;
  if (q.search) filter.description = new RegExp(escapeRegex(q.search), 'i');
  if (q.from || q.to) {
    filter.createdAt = {};
    if (q.from) filter.createdAt.$gte = new Date(q.from);
    if (q.to) filter.createdAt.$lte = new Date(q.to);
  }
  const [items, total] = await Promise.all([
    ActivityLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ActivityLog.countDocuments(filter),
  ]);
  return ok(res, items, 'OK', 200, pageMeta(page, limit, total));
});
