const Customer = require('../models/Customer');
const Supplier = require('../models/Supplier');
const Sale = require('../models/Sale');
const Purchase = require('../models/Purchase');
const Payment = require('../models/Payment');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created, parsePagination, parseSort, pageMeta, escapeRegex } = require('../utils/helpers');
const { logActivity } = require('../utils/activity');

/* ------------------------------ customers ------------------------------ */
exports.listCustomers = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q);
  const filter = { isDeleted: false };
  if (q.search) { const rx = new RegExp(escapeRegex(q.search), 'i'); filter.$or = [{ name: rx }, { phone: rx }, { email: rx }]; }
  if (q.hasDue === 'true') filter.dueBalance = { $gt: 0 };
  const sort = parseSort(q.sort, ['name', 'createdAt', 'totalPurchaseAmount', 'lastPurchaseAt'], { createdAt: -1 });
  const [items, total] = await Promise.all([Customer.find(filter).sort(sort).skip(skip).limit(limit), Customer.countDocuments(filter)]);
  return ok(res, items, 'OK', 200, pageMeta(page, limit, total));
});

exports.getCustomer = asyncHandler(async (req, res) => {
  const c = await Customer.findOne({ _id: req.params.id, isDeleted: false });
  if (!c) throw ApiError.notFound('Customer not found');
  const history = await Sale.find({ customer: c._id }).sort({ createdAt: -1 }).limit(50)
    .select('invoiceNumber grandTotal amountPaid status paymentStatus createdAt completedAt').lean();
  return ok(res, { ...c.toObject(), purchaseHistory: history });
});

exports.createCustomer = asyncHandler(async (req, res) => {
  if (await Customer.exists({ phone: req.body.phone, isDeleted: false })) throw ApiError.conflict('A customer with this phone number already exists');
  const c = await Customer.create(req.body);
  await logActivity(req, { action: 'create', entity: 'Customer', entityId: c._id, description: `Created customer ${c.name}` });
  return created(res, c, 'Customer created');
});

exports.updateCustomer = asyncHandler(async (req, res) => {
  const c = await Customer.findOne({ _id: req.params.id, isDeleted: false });
  if (!c) throw ApiError.notFound('Customer not found');
  if (req.body.phone !== c.phone && (await Customer.exists({ phone: req.body.phone, isDeleted: false, _id: { $ne: c._id } }))) throw ApiError.conflict('A customer with this phone number already exists');
  Object.assign(c, req.body);
  await c.save();
  await logActivity(req, { action: 'update', entity: 'Customer', entityId: c._id, description: `Updated customer ${c.name}` });
  return ok(res, c, 'Customer updated');
});

exports.deleteCustomer = asyncHandler(async (req, res) => {
  const c = await Customer.findOne({ _id: req.params.id, isDeleted: false });
  if (!c) throw ApiError.notFound('Customer not found');
  if (c.dueBalance > 0) throw ApiError.conflict(`Customer still owes ${c.dueBalance.toFixed(2)}. Collect the balance before deleting.`);
  c.isDeleted = true; // soft delete keeps sales history valid
  await c.save();
  await logActivity(req, { action: 'delete', entity: 'Customer', entityId: c._id, description: `Deleted customer ${c.name}` });
  return ok(res, null, 'Customer deleted');
});

/* ------------------------------ suppliers ------------------------------ */
exports.listSuppliers = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q);
  const filter = { isDeleted: false };
  if (q.search) { const rx = new RegExp(escapeRegex(q.search), 'i'); filter.$or = [{ name: rx }, { contactPerson: rx }, { phone: rx }]; }
  if (q.hasBalance === 'true') filter.outstandingBalance = { $gt: 0 };
  const sort = parseSort(q.sort, ['name', 'createdAt', 'outstandingBalance', 'totalPurchased'], { name: 1 });
  const [items, total] = await Promise.all([Supplier.find(filter).sort(sort).skip(skip).limit(limit), Supplier.countDocuments(filter)]);
  return ok(res, items, 'OK', 200, pageMeta(page, limit, total));
});

exports.getSupplier = asyncHandler(async (req, res) => {
  const s = await Supplier.findOne({ _id: req.params.id, isDeleted: false });
  if (!s) throw ApiError.notFound('Supplier not found');
  const [purchases, payments] = await Promise.all([
    Purchase.find({ supplier: s._id }).sort({ createdAt: -1 }).limit(50).select('poNumber totalAmount amountPaid status paymentStatus createdAt receivedAt').lean(),
    Payment.find({ supplier: s._id }).sort({ paidAt: -1 }).limit(50).populate('purchase', 'poNumber').lean(),
  ]);
  return ok(res, { ...s.toObject(), purchaseHistory: purchases, paymentRecords: payments });
});

exports.createSupplier = asyncHandler(async (req, res) => {
  const s = await Supplier.create(req.body);
  await logActivity(req, { action: 'create', entity: 'Supplier', entityId: s._id, description: `Created supplier ${s.name}` });
  return created(res, s, 'Supplier created');
});

exports.updateSupplier = asyncHandler(async (req, res) => {
  const s = await Supplier.findOne({ _id: req.params.id, isDeleted: false });
  if (!s) throw ApiError.notFound('Supplier not found');
  Object.assign(s, req.body);
  await s.save();
  await logActivity(req, { action: 'update', entity: 'Supplier', entityId: s._id, description: `Updated supplier ${s.name}` });
  return ok(res, s, 'Supplier updated');
});

exports.deleteSupplier = asyncHandler(async (req, res) => {
  const s = await Supplier.findOne({ _id: req.params.id, isDeleted: false });
  if (!s) throw ApiError.notFound('Supplier not found');
  if (s.outstandingBalance > 0) throw ApiError.conflict(`You still owe this supplier ${s.outstandingBalance.toFixed(2)}. Settle the balance first.`);
  if (await Purchase.exists({ supplier: s._id, status: { $in: ['draft', 'ordered'] } })) throw ApiError.conflict('This supplier has open purchase orders. Cancel or receive them first.');
  s.isDeleted = true;
  await s.save();
  await logActivity(req, { action: 'delete', entity: 'Supplier', entityId: s._id, description: `Deleted supplier ${s.name}` });
  return ok(res, null, 'Supplier deleted');
});
