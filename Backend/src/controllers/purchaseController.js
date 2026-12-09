const Purchase = require('../models/Purchase');
const Supplier = require('../models/Supplier');
const PharmacySetting = require('../models/PharmacySetting');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created, parsePagination, parseSort, pageMeta, escapeRegex } = require('../utils/helpers');
const { logActivity } = require('../utils/activity');
const { renderInvoice } = require('../utils/invoicePdf');
const svc = require('../services/purchaseService');

exports.list = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q);
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.supplier) filter.supplier = q.supplier;
  if (q.paymentStatus) filter.paymentStatus = q.paymentStatus;
  if (q.from || q.to) {
    filter.createdAt = {};
    if (q.from) filter.createdAt.$gte = new Date(q.from);
    if (q.to) filter.createdAt.$lte = new Date(`${q.to}T23:59:59.999Z`);
  }
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    const ids = await Supplier.find({ name: rx }).distinct('_id');
    filter.$or = [{ poNumber: rx }, { supplier: { $in: ids } }];
  }
  const sort = parseSort(q.sort, ['createdAt', 'totalAmount', 'poNumber'], { createdAt: -1 });
  const [items, total] = await Promise.all([
    Purchase.find(filter).populate('supplier', 'name').sort(sort).skip(skip).limit(limit).lean(),
    Purchase.countDocuments(filter),
  ]);
  return ok(res, items.map((p) => ({ ...p, itemCount: (p.items || []).length })), 'OK', 200, pageMeta(page, limit, total));
});

exports.get = asyncHandler(async (req, res) => {
  const p = await svc.loadFull(req.params.id);
  if (!p) throw ApiError.notFound('Purchase not found');
  return ok(res, p);
});

exports.create = asyncHandler(async (req, res) => {
  const p = await svc.createPurchase({ payload: req.body, user: req.user });
  await logActivity(req, { action: 'create', entity: 'Purchase', entityId: p._id, description: `Created purchase ${p.poNumber} (${p.totalAmount})` });
  return created(res, p, 'Purchase created');
});

exports.update = asyncHandler(async (req, res) => {
  const p = await svc.updatePurchase({ id: req.params.id, payload: req.body });
  await logActivity(req, { action: 'update', entity: 'Purchase', entityId: p._id, description: `Updated purchase ${p.poNumber}` });
  return ok(res, p, 'Purchase updated');
});

exports.receive = asyncHandler(async (req, res) => {
  const p = await svc.receivePurchase({ id: req.params.id, user: req.user });
  await logActivity(req, { action: 'purchase_receive', entity: 'Purchase', entityId: p._id, description: `Received purchase ${p.poNumber}; stock increased` });
  return ok(res, p, 'Purchase received and stock updated');
});

exports.cancel = asyncHandler(async (req, res) => {
  const p = await svc.cancelPurchase({ id: req.params.id, reason: req.body.reason });
  await logActivity(req, { action: 'cancel', entity: 'Purchase', entityId: p._id, description: `Cancelled purchase ${p.poNumber}` });
  return ok(res, p, 'Purchase cancelled');
});

exports.invoice = asyncHandler(async (req, res) => {
  const p = await svc.loadFull(req.params.id);
  if (!p) throw ApiError.notFound('Purchase not found');
  const settings = await PharmacySetting.get();
  return ok(res, { purchase: p, settings });
});

exports.invoicePdf = asyncHandler(async (req, res) => {
  const p = await svc.loadFull(req.params.id);
  if (!p) throw ApiError.notFound('Purchase not found');
  const settings = await PharmacySetting.get();
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${p.poNumber}.pdf"`);
  renderInvoice(res, settings, {
    kind: 'Purchase Invoice', number: p.poNumber, date: p.orderDate || p.createdAt, status: p.status.toUpperCase(),
    party: { label: 'Supplier', lines: [p.supplier && p.supplier.name, p.supplier && p.supplier.phone, p.supplier && p.supplier.address] },
    rows: p.items.map((i) => ({ name: i.medicineName, detail: `Batch ${i.batchNumber}, exp ${new Date(i.expiryDate).toISOString().slice(0, 10)}`, qty: i.quantity, price: i.purchasePrice, total: i.lineTotal })),
    totals: [['Subtotal', p.subtotal], ['Discount', -p.discountAmount], ['Tax', p.taxAmount], ['Total', p.totalAmount, true], ['Paid', p.amountPaid], ['Balance', Math.max(p.totalAmount - p.amountPaid, 0)]],
  });
});
