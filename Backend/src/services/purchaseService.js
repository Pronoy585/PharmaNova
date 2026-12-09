const Purchase = require('../models/Purchase');
const PurchaseItem = require('../models/PurchaseItem');
const Medicine = require('../models/Medicine');
const Supplier = require('../models/Supplier');
const Payment = require('../models/Payment');
const Counter = require('../models/Counter');
const ApiError = require('../utils/ApiError');
const { round2, withTransaction, sess } = require('../utils/helpers');
const inventory = require('./inventoryService');
const { notify } = require('./notificationService');

const pad = (n, w = 6) => String(n).padStart(w, '0');

async function buildItems(items, session) {
  const ids = [...new Set(items.map((i) => String(i.medicineId)))];
  const meds = await Medicine.find({ _id: { $in: ids }, isDeleted: false }, 'name', sess(session)).lean();
  if (meds.length !== ids.length) throw ApiError.unprocessable('One or more medicines no longer exist');
  const names = new Map(meds.map((m) => [String(m._id), m.name]));
  const now = new Date();
  return items.map((i) => {
    if (new Date(i.expiryDate) <= now) throw ApiError.unprocessable(`Expiry date for ${names.get(String(i.medicineId))} must be in the future`);
    if (i.manufacturingDate && new Date(i.manufacturingDate) >= new Date(i.expiryDate)) {
      throw ApiError.unprocessable(`Manufacturing date must be before expiry for ${names.get(String(i.medicineId))}`);
    }
    return {
      medicine: i.medicineId, medicineName: names.get(String(i.medicineId)), batchNumber: i.batchNumber,
      quantity: i.quantity, purchasePrice: i.purchasePrice, manufacturingDate: i.manufacturingDate,
      expiryDate: i.expiryDate, lineTotal: round2(i.quantity * i.purchasePrice),
    };
  });
}

function totals(lines, discountAmount = 0, taxAmount = 0) {
  const subtotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0));
  if (discountAmount > subtotal) throw ApiError.unprocessable('Discount cannot exceed the subtotal');
  return { subtotal, discountAmount: round2(discountAmount), taxAmount: round2(taxAmount), totalAmount: round2(subtotal - discountAmount + taxAmount) };
}

async function createPurchase({ payload, user }) {
  const supplier = await Supplier.findOne({ _id: payload.supplierId, isDeleted: false });
  if (!supplier) throw ApiError.unprocessable('Supplier not found');

  const id = await withTransaction(async (session) => {
    const lines = await buildItems(payload.items, session);
    const t = totals(lines, payload.discountAmount, payload.taxAmount);
    const seq = await Counter.next('purchase', session);
    const [purchase] = await Purchase.create([{
      poNumber: `PO-${new Date().getFullYear()}-${pad(seq)}`, supplier: supplier._id, ...t,
      status: payload.status || 'ordered', expectedDate: payload.expectedDate, notes: payload.notes, createdBy: user._id,
    }], sess(session));
    const items = await PurchaseItem.create(lines.map((l) => ({ ...l, purchase: purchase._id })), { ...sess(session), ordered: true });
    purchase.items = items.map((i) => i._id);

    if (payload.payment && payload.payment.amount > 0) {
      const p = payload.payment;
      if (p.amount > t.totalAmount + 1e-9) throw ApiError.unprocessable('Advance payment cannot exceed the purchase total');
      if (p.method === 'mfs' && (!p.provider || !p.reference)) throw ApiError.unprocessable('Mobile financial service payments need a provider and transaction ID');
      await Payment.create([{
        type: 'purchase', purchase: purchase._id, supplier: supplier._id, method: p.method, provider: p.provider,
        reference: p.reference, amount: p.amount, createdBy: user._id,
      }], sess(session));
      purchase.amountPaid = round2(p.amount);
      purchase.paymentStatus = p.amount >= t.totalAmount ? 'paid' : 'partial';
    }
    await purchase.save(sess(session));
    return purchase._id;
  });
  return loadFull(id);
}

async function updatePurchase({ id, payload }) {
  await withTransaction(async (session) => {
    const purchase = await Purchase.findById(id, null, sess(session));
    if (!purchase) throw ApiError.notFound('Purchase not found');
    if (!['draft', 'ordered'].includes(purchase.status)) throw ApiError.conflict(`A ${purchase.status} purchase cannot be edited`);
    if (payload.items) {
      const lines = await buildItems(payload.items, session);
      await PurchaseItem.deleteMany({ purchase: purchase._id }, sess(session));
      const items = await PurchaseItem.create(lines.map((l) => ({ ...l, purchase: purchase._id })), { ...sess(session), ordered: true });
      purchase.items = items.map((i) => i._id);
      const t = totals(lines, payload.discountAmount ?? purchase.discountAmount, payload.taxAmount ?? purchase.taxAmount);
      if (purchase.amountPaid > t.totalAmount) throw ApiError.unprocessable('New total is below the amount already paid');
      Object.assign(purchase, t);
      purchase.paymentStatus = purchase.amountPaid >= t.totalAmount && t.totalAmount > 0 ? 'paid' : purchase.amountPaid > 0 ? 'partial' : 'unpaid';
    }
    if (payload.supplierId) {
      const s = await Supplier.findOne({ _id: payload.supplierId, isDeleted: false }, null, sess(session));
      if (!s) throw ApiError.unprocessable('Supplier not found');
      purchase.supplier = s._id;
    }
    ['expectedDate', 'notes', 'status'].forEach((k) => { if (payload[k] !== undefined) purchase[k] = payload[k]; });
    await purchase.save(sess(session));
  });
  return loadFull(id);
}

/** Receiving adds every line to stock as a batch and recognises the supplier liability. */
async function receivePurchase({ id, user }) {
  await withTransaction(async (session) => {
    const purchase = await Purchase.findById(id, null, sess(session));
    if (!purchase) throw ApiError.notFound('Purchase not found');
    if (purchase.status === 'received') throw ApiError.conflict('Purchase has already been received');
    if (purchase.status === 'cancelled') throw ApiError.conflict('A cancelled purchase cannot be received');
    if (purchase.status === 'draft') throw ApiError.conflict('Mark the purchase as ordered before receiving it');

    const items = await PurchaseItem.find({ purchase: purchase._id }, null, sess(session));
    for (const it of items) {
      await inventory.addStock({
        medicineId: it.medicine, batchNumber: it.batchNumber, quantity: it.quantity, purchasePrice: it.purchasePrice,
        manufacturingDate: it.manufacturingDate, expiryDate: it.expiryDate, supplier: purchase.supplier, purchase: purchase._id,
        type: 'purchase', reference: purchase.poNumber, refModel: 'Purchase', refId: purchase._id, user, session,
      });
      // keep the catalogue's latest cost in sync
      await Medicine.updateOne({ _id: it.medicine }, { $set: { purchasePrice: it.purchasePrice, supplier: purchase.supplier } }, sess(session));
    }

    purchase.status = 'received';
    purchase.receivedAt = new Date();
    purchase.receivedBy = user._id;
    await purchase.save(sess(session));

    await Supplier.updateOne({ _id: purchase.supplier }, {
      $inc: { outstandingBalance: round2(purchase.totalAmount - purchase.amountPaid), totalPurchased: purchase.totalAmount },
    }, sess(session));
  });

  const purchase = await loadFull(id);
  notify({
    type: 'new_purchase', severity: 'info', title: 'Purchase received',
    message: `${purchase.poNumber} received — stock updated.`, link: `/purchases/${purchase._id}`, dedupeKey: `purchase:${purchase._id}`,
  });
  return purchase;
}

async function cancelPurchase({ id, reason }) {
  const purchase = await Purchase.findById(id);
  if (!purchase) throw ApiError.notFound('Purchase not found');
  if (purchase.status === 'received') throw ApiError.conflict('Received purchases cannot be cancelled');
  if (purchase.status === 'cancelled') throw ApiError.conflict('Purchase is already cancelled');
  purchase.status = 'cancelled';
  if (reason) purchase.notes = `${purchase.notes ? `${purchase.notes}\n` : ''}Cancelled: ${reason}`;
  await purchase.save();
  return loadFull(id);
}

const loadFull = (id) => Purchase.findById(id).populate('supplier', 'name phone email address').populate('items').populate('createdBy', 'name');

module.exports = { createPurchase, updatePurchase, receivePurchase, cancelPurchase, loadFull };
