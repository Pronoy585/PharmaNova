const Expense = require('../models/Expense');
const Notification = require('../models/Notification');
const PharmacySetting = require('../models/PharmacySetting');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created, parsePagination, parseSort, pageMeta, escapeRegex, resolveRange, round2 } = require('../utils/helpers');
const { logActivity } = require('../utils/activity');
const { toCsv, toPdf } = require('../utils/exporter');
const { getReport, REPORT_TYPES } = require('../services/reportService');
const { getDashboard } = require('../services/dashboardService');
const { syncAlerts } = require('../services/notificationService');

/* ------------------------------- expenses ------------------------------ */
exports.listExpenses = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q);
  const filter = {};
  if (q.category) filter.category = q.category;
  if (q.method) filter.paymentMethod = q.method;
  if (q.search) { const rx = new RegExp(escapeRegex(q.search), 'i'); filter.$or = [{ title: rx }, { description: rx }]; }
  if (q.from || q.to) {
    filter.date = {};
    if (q.from) filter.date.$gte = new Date(q.from);
    if (q.to) filter.date.$lte = new Date(`${q.to}T23:59:59.999Z`);
  }
  const sort = parseSort(q.sort, ['date', 'amount', 'createdAt'], { date: -1 });
  const [items, total, [sum]] = await Promise.all([
    Expense.find(filter).populate('createdBy', 'name').sort(sort).skip(skip).limit(limit),
    Expense.countDocuments(filter),
    Expense.aggregate([{ $match: filter }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
  ]);
  return ok(res, items, 'OK', 200, { ...pageMeta(page, limit, total), totalAmount: round2(sum ? sum.total : 0) });
});

exports.expenseCategories = asyncHandler(async (_req, res) => ok(res, Expense.CATEGORIES));

/** Monthly summary for a year, broken down by category. */
exports.expenseSummary = asyncHandler(async (req, res) => {
  const settings = await PharmacySetting.get();
  const year = Number((req.validatedQuery || req.query).year) || new Date().getFullYear();
  const start = new Date(Date.UTC(year, 0, 1));
  const end = new Date(Date.UTC(year + 1, 0, 1));
  const rows = await Expense.aggregate([
    { $match: { date: { $gte: start, $lt: end } } },
    { $group: { _id: { m: { $month: { date: '$date', timezone: settings.timezone } }, c: '$category' }, total: { $sum: '$amount' } } },
  ]);
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, total: 0, byCategory: {} }));
  rows.forEach((r) => {
    const m = months[r._id.m - 1];
    m.total = round2(m.total + r.total);
    m.byCategory[r._id.c] = round2(r.total);
  });
  return ok(res, { year, months, yearTotal: round2(months.reduce((s, m) => s + m.total, 0)) });
});

exports.createExpense = asyncHandler(async (req, res) => {
  const e = await Expense.create({ ...req.body, createdBy: req.user._id });
  await logActivity(req, { action: 'create', entity: 'Expense', entityId: e._id, description: `Added expense "${e.title}" (${e.amount})` });
  return created(res, e, 'Expense added');
});

exports.updateExpense = asyncHandler(async (req, res) => {
  const e = await Expense.findById(req.params.id);
  if (!e) throw ApiError.notFound('Expense not found');
  Object.assign(e, req.body);
  await e.save();
  await logActivity(req, { action: 'update', entity: 'Expense', entityId: e._id, description: `Updated expense "${e.title}"` });
  return ok(res, e, 'Expense updated');
});

exports.deleteExpense = asyncHandler(async (req, res) => {
  const e = await Expense.findById(req.params.id);
  if (!e) throw ApiError.notFound('Expense not found');
  await e.deleteOne();
  await logActivity(req, { action: 'delete', entity: 'Expense', entityId: e._id, description: `Deleted expense "${e.title}" (${e.amount})` });
  return ok(res, null, 'Expense deleted');
});

/* ------------------------------- reports ------------------------------- */
exports.reportTypes = asyncHandler(async (_req, res) => ok(res, REPORT_TYPES));

exports.report = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const report = await getReport(req.params.type, q);
  const format = q.format || 'json';
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.type}-${stamp}.csv"`);
    return res.send(toCsv(report));
  }
  if (format === 'pdf') {
    const settings = await PharmacySetting.get();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.type}-${stamp}.pdf"`);
    return toPdf(report, res, { pharmacyName: settings.pharmacyName });
  }
  return ok(res, report);
});

/* ---------------------------- notifications ---------------------------- */
exports.listNotifications = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q, { defaultLimit: 15 });
  const filter = {};
  if (q.type) filter.type = q.type;
  if (q.unread === 'true') filter.readBy = { $ne: req.user._id };
  const [items, total, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ readBy: { $ne: req.user._id } }),
  ]);
  const uid = String(req.user._id);
  const data = items.map(({ readBy, ...n }) => ({ ...n, isRead: (readBy || []).some((id) => String(id) === uid) }));
  return ok(res, data, 'OK', 200, { ...pageMeta(page, limit, total), unread });
});

exports.unreadCount = asyncHandler(async (req, res) => ok(res, { unread: await Notification.countDocuments({ readBy: { $ne: req.user._id } }) }));

exports.markRead = asyncHandler(async (req, res) => {
  const n = await Notification.findByIdAndUpdate(req.params.id, { $addToSet: { readBy: req.user._id } }, { returnDocument: 'after' });
  if (!n) throw ApiError.notFound('Notification not found');
  return ok(res, null, 'Marked as read');
});

exports.markUnread = asyncHandler(async (req, res) => {
  const n = await Notification.findByIdAndUpdate(req.params.id, { $pull: { readBy: req.user._id } }, { returnDocument: 'after' });
  if (!n) throw ApiError.notFound('Notification not found');
  return ok(res, null, 'Marked as unread');
});

exports.markAllRead = asyncHandler(async (req, res) => {
  await Notification.updateMany({ readBy: { $ne: req.user._id } }, { $addToSet: { readBy: req.user._id } });
  return ok(res, null, 'All notifications marked as read');
});

exports.scanAlerts = asyncHandler(async (_req, res) => {
  const created_ = await syncAlerts();
  return ok(res, { created: created_ }, 'Alert scan complete');
});

/* ------------------------------ dashboard ------------------------------ */
exports.dashboard = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  return ok(res, await getDashboard({ range: q.range || 'month', from: q.from, to: q.to }));
});

/* ------------------------------- settings ------------------------------ */
exports.getSettings = asyncHandler(async (_req, res) => ok(res, await PharmacySetting.get()));

/** Subset safe for every logged-in user (POS needs tax + currency). */
exports.publicSettings = asyncHandler(async (_req, res) => {
  const s = (await PharmacySetting.get()).toObject();
  return ok(res, {
    pharmacyName: s.pharmacyName, logo: s.logo, currency: s.currency, currencySymbol: s.currencySymbol, timezone: s.timezone,
    dateFormat: s.dateFormat, tax: s.tax, stockAlertThreshold: s.stockAlertThreshold, expiryAlertDays: s.expiryAlertDays,
    maxDiscountPercent: s.maxDiscountPercent, invoice: s.invoice, address: s.address, phone: s.phone, email: s.email,
  });
});

exports.updateSettings = asyncHandler(async (req, res) => {
  const s = await PharmacySetting.get();
  const { invoice, tax, ...rest } = req.body;
  Object.assign(s, rest);
  if (invoice) Object.assign(s.invoice, invoice);
  if (tax) Object.assign(s.tax, tax);
  await s.save();
  await logActivity(req, { action: 'update', entity: 'PharmacySetting', entityId: s._id, description: 'Updated pharmacy settings', meta: { fields: Object.keys(req.body) } });
  return ok(res, s, 'Settings saved');
});

/* -------------------------------- uploads ------------------------------ */
exports.uploadImage = asyncHandler(async (req, res) => {
  const url = `/uploads/${req.file.filename}`;
  await logActivity(req, { action: 'upload', entity: 'File', description: `Uploaded image ${req.file.filename}` });
  return created(res, { url, size: req.file.size }, 'Image uploaded');
});

exports.resolveRange = resolveRange;
