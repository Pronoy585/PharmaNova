const MedicineBatch = require('../models/MedicineBatch');
const Medicine = require('../models/Medicine');
const InventoryTransaction = require('../models/InventoryTransaction');
const PharmacySetting = require('../models/PharmacySetting');
const Supplier = require('../models/Supplier');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created, parsePagination, pageMeta, withTransaction, escapeRegex, round2 } = require('../utils/helpers');
const { logActivity } = require('../utils/activity');
const inventory = require('../services/inventoryService');
const { syncAlerts } = require('../services/notificationService');

exports.stockIn = asyncHandler(async (req, res) => {
  const b = req.body;
  if (b.supplierId && !(await Supplier.exists({ _id: b.supplierId, isDeleted: false }))) throw ApiError.unprocessable('Supplier not found');
  const batch = await withTransaction((session) => inventory.addStock({
    medicineId: b.medicineId, batchNumber: b.batchNumber, quantity: b.quantity, purchasePrice: b.purchasePrice,
    manufacturingDate: b.manufacturingDate, expiryDate: b.expiryDate, supplier: b.supplierId,
    location: b.location || inventory.DEFAULT_LOCATION, type: 'stock_in', reason: b.reason || 'Manual stock in', user: req.user, session,
  }));
  await logActivity(req, { action: 'stock_in', entity: 'MedicineBatch', entityId: batch._id, description: `Stock in ${b.quantity} × batch ${batch.batchNumber}` });
  return created(res, batch, 'Stock added');
});

exports.stockOut = asyncHandler(async (req, res) => {
  const b = req.body;
  const batch = await withTransaction((session) => inventory.removeFromBatch({
    batchId: b.batchId, quantity: b.quantity, type: b.type, reason: b.reason, user: req.user, session,
  }));
  await logActivity(req, { action: b.type, entity: 'MedicineBatch', entityId: batch._id, description: `Removed ${b.quantity} from batch ${batch.batchNumber} (${b.reason})` });
  return ok(res, batch, 'Stock removed');
});

exports.adjust = asyncHandler(async (req, res) => {
  const b = req.body;
  const batch = await withTransaction((session) => inventory.adjustBatch({
    batchId: b.batchId, newQuantity: b.newQuantity, reason: b.reason, user: req.user, session,
  }));
  await logActivity(req, { action: 'stock_adjust', entity: 'MedicineBatch', entityId: batch._id, description: `Adjusted batch ${batch.batchNumber} to ${b.newQuantity} (${b.reason})` });
  return ok(res, batch, 'Stock adjusted');
});

exports.transfer = asyncHandler(async (req, res) => {
  const b = req.body;
  const result = await withTransaction((session) => inventory.transferBatch({
    batchId: b.batchId, quantity: b.quantity, toLocation: b.toLocation, reason: b.reason, user: req.user, session,
  }));
  await logActivity(req, { action: 'stock_transfer', entity: 'MedicineBatch', entityId: b.batchId, description: `Transferred ${b.quantity} to ${b.toLocation}` });
  return ok(res, result, 'Stock transferred');
});

exports.history = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q, { defaultLimit: 15 });
  const filter = {};
  if (q.medicine) filter.medicine = q.medicine;
  if (q.type) filter.type = q.type;
  if (q.from || q.to) {
    filter.createdAt = {};
    if (q.from) filter.createdAt.$gte = new Date(q.from);
    if (q.to) filter.createdAt.$lte = new Date(q.to);
  }
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    const ids = await Medicine.find({ name: rx }).distinct('_id');
    filter.$or = [{ medicine: { $in: ids } }, { reference: rx }, { batchNumber: rx }];
  }
  const [items, total] = await Promise.all([
    InventoryTransaction.find(filter).populate('medicine', 'name strength medicineId').populate('performedBy', 'name')
      .sort({ createdAt: -1 }).skip(skip).limit(limit),
    InventoryTransaction.countDocuments(filter),
  ]);
  return ok(res, items, 'OK', 200, pageMeta(page, limit, total));
});

/** Batch list with FEFO ordering and expiry status. */
exports.batches = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q, { defaultLimit: 15 });
  const settings = await PharmacySetting.get();
  const now = new Date();
  const soon = new Date(now.getTime() + settings.expiryAlertDays * 86400000);
  const filter = {};
  if (q.medicine) filter.medicine = q.medicine;
  if (q.location) filter.location = q.location;
  if (q.inStock !== 'false') filter.quantity = { $gt: 0 };
  if (q.status === 'expired') { filter.expiryDate = { $lte: now }; filter.status = 'active'; }
  else if (q.status === 'expiring') { filter.expiryDate = { $gt: now, $lte: soon }; filter.status = 'active'; }
  else if (q.status === 'valid') { filter.expiryDate = { $gt: soon }; filter.status = 'active'; }
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    const ids = await Medicine.find({ name: rx, isDeleted: false }).distinct('_id');
    filter.$or = [{ medicine: { $in: ids } }, { batchNumber: rx }];
  }
  const [items, total] = await Promise.all([
    MedicineBatch.find(filter).populate('medicine', 'name strength medicineId').populate('supplier', 'name')
      .sort({ expiryDate: 1, _id: 1 }).skip(skip).limit(limit).lean(),
    MedicineBatch.countDocuments(filter),
  ]);
  const data = items.map((b) => ({
    ...b,
    expiryStatus: b.expiryDate <= now ? 'expired' : b.expiryDate <= soon ? 'expiring' : 'valid',
    daysToExpiry: Math.ceil((b.expiryDate - now) / 86400000),
  }));
  return ok(res, data, 'OK', 200, pageMeta(page, limit, total));
});

exports.locations = asyncHandler(async (_req, res) => {
  const list = await MedicineBatch.distinct('location');
  if (!list.includes(inventory.DEFAULT_LOCATION)) list.unshift(inventory.DEFAULT_LOCATION);
  return ok(res, list);
});

/** Stock levels & alert lists used by the Inventory page. */
exports.alerts = asyncHandler(async (_req, res) => {
  const settings = await PharmacySetting.get();
  const now = new Date();
  const soon = new Date(now.getTime() + settings.expiryAlertDays * 86400000);
  const base = { isDeleted: false };
  const [low, out, expiring, expired] = await Promise.all([
    Medicine.find({ ...base, stockQuantity: { $gt: 0 }, $expr: { $lte: ['$stockQuantity', '$minStockLevel'] } }).select('name strength stockQuantity minStockLevel medicineId').sort({ stockQuantity: 1 }).limit(100).lean(),
    Medicine.find({ ...base, stockQuantity: 0 }).select('name strength medicineId minStockLevel').sort({ name: 1 }).limit(100).lean(),
    MedicineBatch.find({ status: 'active', quantity: { $gt: 0 }, expiryDate: { $gt: now, $lte: soon } }).populate('medicine', 'name strength').sort({ expiryDate: 1 }).limit(100).lean(),
    MedicineBatch.find({ status: 'active', quantity: { $gt: 0 }, expiryDate: { $lte: now } }).populate('medicine', 'name strength').sort({ expiryDate: 1 }).limit(100).lean(),
  ]);
  const value = expired.reduce((s, b) => s + b.quantity * b.purchasePrice, 0);
  return ok(res, { lowStock: low, outOfStock: out, expiring, expired, expiredValue: round2(value), expiryAlertDays: settings.expiryAlertDays });
});

/** Re-evaluates sellable stock (expiry rolls batches out of stock) and raises notifications. */
exports.refresh = asyncHandler(async (_req, res) => {
  const count = await inventory.recalcAll();
  const alerts = await syncAlerts();
  return ok(res, { medicinesChecked: count, newAlerts: alerts }, 'Inventory refreshed');
});
