const Sale = require('../models/Sale');
const SaleItem = require('../models/SaleItem');
const Medicine = require('../models/Medicine');
const Customer = require('../models/Customer');
const Payment = require('../models/Payment');
const Counter = require('../models/Counter');
const PharmacySetting = require('../models/PharmacySetting');
const ApiError = require('../utils/ApiError');
const { round2, withTransaction, sess } = require('../utils/helpers');
const inventory = require('./inventoryService');
const { notify } = require('./notificationService');

const pad = (n, w = 6) => String(n).padStart(w, '0');

/**
 * Computes all monetary values on the server from database prices.
 * Anything price-like in the client payload is ignored.
 */
async function priceCart({ items, discount, canUnlimitedDiscount, session }) {
  const merged = new Map();
  for (const it of items) merged.set(String(it.medicineId), (merged.get(String(it.medicineId)) || 0) + it.quantity);

  const ids = [...merged.keys()];
  const medicines = await Medicine.find({ _id: { $in: ids }, isDeleted: false }, null, sess(session));
  if (medicines.length !== ids.length) throw ApiError.unprocessable('One or more medicines no longer exist');
  const byId = new Map(medicines.map((m) => [String(m._id), m]));

  const lines = ids.map((id) => {
    const m = byId.get(id);
    const quantity = merged.get(id);
    return {
      medicine: m, medicineId: m._id, medicineName: `${m.name}${m.strength ? ` ${m.strength}` : ''}`,
      sku: m.sku, quantity, unitPrice: m.sellingPrice, lineTotal: round2(m.sellingPrice * quantity),
    };
  });

  const settings = await PharmacySetting.get();
  const subtotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0));

  const dType = discount && discount.type && discount.type !== 'none' ? discount.type : 'none';
  const dValue = dType === 'none' ? 0 : Number(discount.value) || 0;
  let discountAmount = 0;
  if (dType === 'percent') {
    if (dValue < 0 || dValue > 100) throw ApiError.unprocessable('Discount percentage must be between 0 and 100');
    discountAmount = round2((subtotal * dValue) / 100);
  } else if (dType === 'fixed') {
    if (dValue < 0) throw ApiError.unprocessable('Discount cannot be negative');
    if (dValue > subtotal) throw ApiError.unprocessable('Discount cannot exceed the subtotal');
    discountAmount = round2(dValue);
  }
  if (!canUnlimitedDiscount && subtotal > 0 && (discountAmount / subtotal) * 100 > settings.maxDiscountPercent + 1e-9) {
    throw ApiError.forbidden(`Discounts above ${settings.maxDiscountPercent}% need manager approval`);
  }

  const taxRate = settings.tax.enabled ? settings.tax.rate : 0;
  const taxable = round2(subtotal - discountAmount);
  const taxAmount = round2((taxable * taxRate) / 100);
  const grandTotal = round2(taxable + taxAmount);

  return {
    lines, subtotal, discountType: dType, discountValue: dValue, discountAmount, taxRate, taxAmount, grandTotal,
    requiresPrescription: lines.some((l) => l.medicine.prescriptionRequired),
  };
}

/** Validates payment rows and applies them against the amount due. */
function applyPayments(payments = [], grandTotal) {
  let remaining = grandTotal;
  let tendered = 0;
  const rows = [];
  for (const p of payments) {
    if (p.method === 'mfs' && (!p.provider || !p.reference)) {
      throw ApiError.unprocessable('Mobile financial service payments need a provider and transaction ID');
    }
    tendered = round2(tendered + p.amount);
    const apply = round2(Math.min(p.amount, remaining));
    if (apply < p.amount && p.method !== 'cash') {
      throw ApiError.unprocessable(`${p.method === 'card' ? 'Card' : 'Mobile'} payment cannot exceed the amount due`);
    }
    if (apply > 0) rows.push({ ...p, amount: apply });
    remaining = round2(remaining - apply);
  }
  const applied = round2(rows.reduce((s, r) => s + r.amount, 0));
  return { rows, applied, changeGiven: round2(tendered - applied), due: round2(grandTotal - applied) };
}

async function nextInvoiceNumber(session) {
  const settings = await PharmacySetting.get();
  const seq = await Counter.next('invoice', session);
  return `${settings.invoice.prefix || 'INV'}-${new Date().getFullYear()}-${pad(seq)}`;
}

/** Deducts stock (FEFO), records payments and updates the customer for an order. */
async function fulfill({ sale, saleItems, payments, user, session }) {
  let cogs = 0;
  for (const item of saleItems) {
    const allocations = await inventory.deductFEFO({
      medicineId: item.medicine, quantity: item.quantity, type: 'sale',
      reference: sale.invoiceNumber, refModel: 'Sale', refId: sale._id, user, session,
    });
    const cost = allocations.reduce((s, a) => s + a.costPrice * a.quantity, 0);
    item.allocations = allocations;
    item.costPrice = round2(cost / item.quantity);
    await item.save(sess(session));
    cogs += cost;
  }

  const { rows, applied, changeGiven, due } = applyPayments(payments, sale.grandTotal);
  if (!sale.customer && due > 0) {
    throw ApiError.unprocessable('Walk-in sales must be paid in full. Select a customer to leave a balance due.');
  }
  for (const r of rows) {
    await Payment.create([{
      type: 'sale', sale: sale._id, customer: sale.customer, method: r.method, provider: r.provider,
      reference: r.reference, amount: r.amount, createdBy: user._id, paidAt: new Date(),
    }], sess(session));
  }

  sale.costOfGoods = round2(cogs);
  sale.amountPaid = applied;
  sale.changeGiven = changeGiven;
  sale.paymentStatus = applied >= sale.grandTotal ? 'paid' : applied > 0 ? 'partial' : 'unpaid';
  sale.status = 'completed';
  sale.completedAt = new Date();
  await sale.save(sess(session));

  if (sale.customer) {
    await Customer.updateOne({ _id: sale.customer }, {
      $inc: { totalPurchaseAmount: sale.grandTotal, totalOrders: 1, dueBalance: due },
      $set: { lastPurchaseAt: new Date() },
    }, sess(session));
  }
  return sale;
}

async function loadFull(id) {
  return Sale.findById(id)
    .populate('customer', 'name phone email address')
    .populate('cashier', 'name')
    .populate('items');
}

/**
 * Creates a sale (status completed) or an order (status pending).
 * Honors an idempotency key so retries/double-clicks never create a second sale.
 */
async function createSale({ payload, user, canUnlimitedDiscount, status = 'completed' }) {
  const key = payload.idempotencyKey;
  if (key) {
    const existing = await Sale.findOne({ idempotencyKey: key });
    if (existing) return { sale: await loadFull(existing._id), duplicate: true };
  }

  if (payload.customerId) {
    const c = await Customer.findOne({ _id: payload.customerId, isDeleted: false });
    if (!c) throw ApiError.unprocessable('Selected customer does not exist');
  }

  let saleId;
  try {
    saleId = await withTransaction(async (session) => {
      const priced = await priceCart({ items: payload.items, discount: payload.discount, canUnlimitedDiscount, session });
      if (priced.requiresPrescription && !payload.prescriptionVerified) {
        throw ApiError.unprocessable('A prescription is required for one or more items. Confirm the prescription has been verified.');
      }

      const invoiceNumber = await nextInvoiceNumber(session);
      const [sale] = await Sale.create([{
        invoiceNumber, customer: payload.customerId || undefined,
        subtotal: priced.subtotal, discountType: priced.discountType, discountValue: priced.discountValue,
        discountAmount: priced.discountAmount, taxRate: priced.taxRate, taxAmount: priced.taxAmount,
        grandTotal: priced.grandTotal, status: 'pending', paymentStatus: 'unpaid',
        prescriptionVerified: !!payload.prescriptionVerified, notes: payload.notes,
        idempotencyKey: key || undefined, cashier: user._id,
      }], sess(session));

      const saleItems = await SaleItem.create(priced.lines.map((l) => ({
        sale: sale._id, medicine: l.medicineId, medicineName: l.medicineName, sku: l.sku,
        quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal,
      })), { ...sess(session), ordered: true });
      sale.items = saleItems.map((i) => i._id);

      if (status === 'completed') {
        await fulfill({ sale, saleItems, payments: payload.payments || [], user, session });
      } else {
        await sale.save(sess(session));
      }
      return sale._id;
    });
  } catch (err) {
    if (err.code === 11000 && key && /idempotencyKey/.test(JSON.stringify(err.keyPattern || err.message))) {
      const existing = await Sale.findOne({ idempotencyKey: key });
      if (existing) return { sale: await loadFull(existing._id), duplicate: true };
    }
    throw err;
  }

  const sale = await loadFull(saleId);
  if (status === 'completed') {
    notify({
      type: 'new_sale', severity: 'success', title: 'New sale',
      message: `${sale.invoiceNumber} completed — total ${sale.grandTotal.toFixed(2)}`, link: `/sales/${sale._id}`,
      dedupeKey: `sale:${sale._id}`,
    });
  }
  return { sale, duplicate: false };
}

/** Completes a pending order: deducts stock and records payment. */
async function completeOrder({ id, payments, user }) {
  await withTransaction(async (session) => {
    const sale = await Sale.findById(id, null, sess(session));
    if (!sale) throw ApiError.notFound('Order not found');
    if (sale.status !== 'pending') throw ApiError.conflict(`Order is already ${sale.status}`);
    const saleItems = await SaleItem.find({ sale: sale._id }, null, sess(session));
    await fulfill({ sale, saleItems, payments: payments || [], user, session });
  });
  const sale = await loadFull(id);
  notify({
    type: 'new_sale', severity: 'success', title: 'Order completed',
    message: `${sale.invoiceNumber} completed — total ${sale.grandTotal.toFixed(2)}`, link: `/sales/${sale._id}`,
    dedupeKey: `sale:${sale._id}`,
  });
  return sale;
}

/**
 * Cancels a pending order, or refunds a completed sale (stock returns to the original
 * batches, a refund payment + audit trail is recorded, customer totals are reversed).
 */
async function voidSale({ id, reason, user, canRefund }) {
  await withTransaction(async (session) => {
    const sale = await Sale.findById(id, null, sess(session));
    if (!sale) throw ApiError.notFound('Sale not found');
    if (sale.status === 'cancelled' || sale.status === 'refunded') throw ApiError.conflict(`Sale is already ${sale.status}`);

    if (sale.status === 'pending') {
      sale.status = 'cancelled';
      sale.cancelledAt = new Date();
    } else {
      if (!canRefund) throw ApiError.forbidden('You do not have permission to refund completed sales');
      const items = await SaleItem.find({ sale: sale._id }, null, sess(session));
      for (const item of items) {
        await inventory.restoreAllocations({
          medicineId: item.medicine, allocations: item.allocations, reference: sale.invoiceNumber,
          refModel: 'Sale', refId: sale._id, user, reason: `Refund: ${reason}`, session,
        });
      }
      if (sale.amountPaid > 0) {
        const original = await Payment.findOne({ sale: sale._id, type: 'sale' }, null, sess(session)).sort({ createdAt: 1 });
        await Payment.create([{
          type: 'refund', sale: sale._id, customer: sale.customer, method: original ? original.method : 'cash',
          provider: original && original.provider, amount: sale.amountPaid, note: reason, createdBy: user._id,
        }], sess(session));
      }
      if (sale.customer) {
        await Customer.updateOne({ _id: sale.customer }, {
          $inc: { totalPurchaseAmount: -sale.grandTotal, totalOrders: -1, dueBalance: -round2(sale.grandTotal - sale.amountPaid) },
        }, sess(session));
      }
      sale.status = 'refunded';
      sale.paymentStatus = 'refunded';
      sale.refundedAt = new Date();
    }
    sale.cancelReason = reason;
    sale.cancelledBy = user._id;
    await sale.save(sess(session));
  });
  return loadFull(id);
}

module.exports = { priceCart, applyPayments, createSale, completeOrder, voidSale, loadFull };
