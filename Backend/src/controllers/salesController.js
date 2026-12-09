const Sale = require('../models/Sale');
const SaleItem = require('../models/SaleItem');
const Customer = require('../models/Customer');
const Payment = require('../models/Payment');
const PharmacySetting = require('../models/PharmacySetting');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created, parsePagination, parseSort, pageMeta, escapeRegex, resolveRange } = require('../utils/helpers');
const { logActivity } = require('../utils/activity');
const { can } = require('../middleware/auth');
const { renderInvoice } = require('../utils/invoicePdf');
const sales = require('../services/salesService');
const payments = require('../services/paymentService');

async function buildFilter(req, { orders = false } = {}) {
  const q = req.validatedQuery || req.query;
  const filter = {};
  if (orders) {
    if (q.status === 'cancelled') filter.status = { $in: ['cancelled', 'refunded'] };
    else if (q.status) filter.status = q.status;
  } else if (q.status) filter.status = q.status;
  if (q.paymentStatus) filter.paymentStatus = q.paymentStatus;
  if (q.customer) filter.customer = q.customer;
  if (q.from || q.to || q.range) {
    const settings = await PharmacySetting.get();
    const { start, end } = q.range ? resolveRange(q.range, q.from, q.to, settings.timezone) : { start: q.from ? new Date(q.from) : null, end: q.to ? new Date(`${q.to}T23:59:59.999Z`) : null };
    filter.createdAt = {};
    if (start) filter.createdAt.$gte = start;
    if (end) filter.createdAt.$lte = end;
  }
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    const custIds = await Customer.find({ $or: [{ name: rx }, { phone: rx }] }).distinct('_id');
    filter.$or = [{ invoiceNumber: rx }, { customer: { $in: custIds } }];
  }
  // Staff without "read_all" only see their own sales
  if (!can(req, 'sales:read_all')) filter.cashier = req.user._id;
  return filter;
}

async function listImpl(req, res, opts) {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q);
  const filter = await buildFilter(req, opts);
  const sort = parseSort(q.sort, ['createdAt', 'grandTotal', 'invoiceNumber'], { createdAt: -1 });
  const [items, total] = await Promise.all([
    Sale.find(filter).populate('customer', 'name phone').populate('cashier', 'name').sort(sort).skip(skip).limit(limit).lean(),
    Sale.countDocuments(filter),
  ]);
  const [totals] = await Sale.aggregate([
    { $match: filter },
    { $group: { _id: null, amount: { $sum: '$grandTotal' }, count: { $sum: 1 } } },
  ]);
  return ok(res, items.map((s) => ({ ...s, itemCount: (s.items || []).length })), 'OK', 200, { ...pageMeta(page, limit, total), totalAmount: totals ? totals.amount : 0 });
}

exports.list = asyncHandler((req, res) => listImpl(req, res, {}));
exports.listOrders = asyncHandler((req, res) => listImpl(req, res, { orders: true }));

exports.orderCounts = asyncHandler(async (req, res) => {
  const base = {};
  if (!can(req, 'sales:read_all')) base.cashier = req.user._id;
  const rows = await Sale.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const m = Object.fromEntries(rows.map((r) => [r._id, r.n]));
  return ok(res, {
    all: rows.reduce((s, r) => s + r.n, 0), pending: m.pending || 0, completed: m.completed || 0, cancelled: (m.cancelled || 0) + (m.refunded || 0),
  });
});

async function getOwned(req) {
  const sale = await sales.loadFull(req.params.id);
  if (!sale) throw ApiError.notFound('Sale not found');
  if (!can(req, 'sales:read_all') && String(sale.cashier && sale.cashier._id) !== String(req.user._id)) throw ApiError.forbidden();
  return sale;
}

exports.get = asyncHandler(async (req, res) => {
  const sale = await getOwned(req);
  const pays = await Payment.find({ sale: sale._id }).sort({ createdAt: 1 }).lean();
  return ok(res, { ...sale.toObject(), payments: pays });
});

/** Server-side price quote so the POS never relies on client arithmetic. */
exports.quote = asyncHandler(async (req, res) => {
  const priced = await sales.priceCart({
    items: req.body.items, discount: req.body.discount, canUnlimitedDiscount: can(req, 'sales:unlimited_discount'),
  });
  return ok(res, {
    lines: priced.lines.map((l) => ({ medicineId: l.medicineId, name: l.medicineName, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    subtotal: priced.subtotal, discountAmount: priced.discountAmount, taxRate: priced.taxRate, taxAmount: priced.taxAmount,
    grandTotal: priced.grandTotal, requiresPrescription: priced.requiresPrescription,
  });
});

exports.create = asyncHandler(async (req, res) => {
  const key = req.body.idempotencyKey || req.headers['idempotency-key'];
  const { sale, duplicate } = await sales.createSale({
    payload: { ...req.body, idempotencyKey: key }, user: req.user, canUnlimitedDiscount: can(req, 'sales:unlimited_discount'),
  });
  if (!duplicate) await logActivity(req, { action: 'sale', entity: 'Sale', entityId: sale._id, description: `Sale ${sale.invoiceNumber} total ${sale.grandTotal}` });
  return duplicate ? ok(res, { ...sale.toObject(), duplicate: true }, 'This sale was already processed') : created(res, sale, 'Sale completed');
});

exports.createOrder = asyncHandler(async (req, res) => {
  const key = req.body.idempotencyKey || req.headers['idempotency-key'];
  const { sale, duplicate } = await sales.createSale({
    payload: { ...req.body, idempotencyKey: key }, user: req.user, canUnlimitedDiscount: can(req, 'sales:unlimited_discount'), status: 'pending',
  });
  if (!duplicate) await logActivity(req, { action: 'order_create', entity: 'Sale', entityId: sale._id, description: `Order ${sale.invoiceNumber} placed` });
  return duplicate ? ok(res, sale, 'This order was already placed') : created(res, sale, 'Order placed');
});

exports.updateOrderStatus = asyncHandler(async (req, res) => {
  const { status, payments: pay, reason } = req.body;
  let sale;
  if (status === 'completed') {
    sale = await sales.completeOrder({ id: req.params.id, payments: pay, user: req.user });
    await logActivity(req, { action: 'order_complete', entity: 'Sale', entityId: sale._id, description: `Order ${sale.invoiceNumber} completed` });
  } else {
    sale = await sales.voidSale({ id: req.params.id, reason: reason || 'Cancelled', user: req.user, canRefund: can(req, 'sales:refund') });
    await logActivity(req, { action: 'order_cancel', entity: 'Sale', entityId: sale._id, description: `Order ${sale.invoiceNumber} ${sale.status}`, meta: { reason } });
  }
  return ok(res, sale, `Order ${status}`);
});

/** Cancels a pending order or refunds a completed sale (stock returns to its original batches). */
exports.void = asyncHandler(async (req, res) => {
  const sale = await sales.voidSale({ id: req.params.id, reason: req.body.reason, user: req.user, canRefund: can(req, 'sales:refund') });
  await logActivity(req, { action: sale.status === 'refunded' ? 'refund' : 'cancel', entity: 'Sale', entityId: sale._id, description: `Sale ${sale.invoiceNumber} ${sale.status}: ${req.body.reason}` });
  return ok(res, sale, sale.status === 'refunded' ? 'Sale refunded and stock restored' : 'Sale cancelled');
});

exports.invoice = asyncHandler(async (req, res) => {
  const sale = await getOwned(req);
  const [settings, pays] = await Promise.all([PharmacySetting.get(), Payment.find({ sale: sale._id, type: { $in: ['sale', 'refund'] } }).sort({ createdAt: 1 }).lean()]);
  return ok(res, { sale, settings, payments: pays });
});

exports.invoicePdf = asyncHandler(async (req, res) => {
  const sale = await getOwned(req);
  const settings = await PharmacySetting.get();
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${sale.invoiceNumber}.pdf"`);
  const due = Math.max(sale.grandTotal - sale.amountPaid, 0);
  renderInvoice(res, settings, {
    kind: 'Invoice', number: sale.invoiceNumber, date: sale.completedAt || sale.createdAt, status: sale.status.toUpperCase(),
    party: { label: 'Billed to', lines: sale.customer ? [sale.customer.name, sale.customer.phone, sale.customer.address] : ['Walk-in customer'] },
    rows: sale.items.map((i) => ({ name: i.medicineName, qty: i.quantity, price: i.unitPrice, total: i.lineTotal })),
    totals: [
      ['Subtotal', sale.subtotal], ['Discount', -sale.discountAmount], [`Tax (${sale.taxRate}%)`, sale.taxAmount],
      ['Grand total', sale.grandTotal, true], ['Paid', sale.amountPaid], ...(due > 0 && sale.status === 'completed' ? [['Balance due', due]] : []),
    ],
    footer: settings.invoice.footerNote,
  });
});

/* ------------------------------ payments ------------------------------ */
exports.listPayments = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q);
  const filter = {};
  if (q.type) filter.type = q.type;
  if (q.method) filter.method = q.method;
  if (q.sale) filter.sale = q.sale;
  if (q.supplier) filter.supplier = q.supplier;
  if (q.from || q.to) {
    filter.paidAt = {};
    if (q.from) filter.paidAt.$gte = new Date(q.from);
    if (q.to) filter.paidAt.$lte = new Date(`${q.to}T23:59:59.999Z`);
  }
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    const saleIds = await Sale.find({ invoiceNumber: rx }).distinct('_id');
    filter.$or = [{ reference: rx }, { sale: { $in: saleIds } }];
  }
  const [items, total, sums] = await Promise.all([
    Payment.find(filter).populate('sale', 'invoiceNumber').populate('purchase', 'poNumber').populate('supplier', 'name').populate('customer', 'name')
      .sort({ paidAt: -1 }).skip(skip).limit(limit).lean(),
    Payment.countDocuments(filter),
    Payment.aggregate([{ $match: filter }, { $group: { _id: '$type', amount: { $sum: '$amount' } } }]),
  ]);
  const s = Object.fromEntries(sums.map((x) => [x._id, x.amount]));
  return ok(res, items, 'OK', 200, { ...pageMeta(page, limit, total), received: s.sale || 0, refunded: s.refund || 0, paidOut: (s.purchase || 0) + (s.supplier_payment || 0) });
});

exports.createPayment = asyncHandler(async (req, res) => {
  const { saleId, supplierId, purchaseId, ...payment } = req.body;
  const doc = saleId
    ? await payments.paySale({ saleId, payment, user: req.user })
    : await payments.paySupplier({ supplierId, purchaseId, payment, user: req.user });
  await logActivity(req, { action: 'payment', entity: 'Payment', entityId: doc._id, description: `Recorded ${doc.type} payment of ${doc.amount} via ${doc.method}` });
  return created(res, doc, 'Payment recorded');
});

exports.SaleItem = SaleItem;
