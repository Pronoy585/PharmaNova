const Sale = require('../models/Sale');
const Customer = require('../models/Customer');
const Purchase = require('../models/Purchase');
const Supplier = require('../models/Supplier');
const Payment = require('../models/Payment');
const ApiError = require('../utils/ApiError');
const { round2, withTransaction, sess } = require('../utils/helpers');

function assertMethod(p) {
  if (p.method === 'mfs' && (!p.provider || !p.reference)) {
    throw ApiError.unprocessable('Mobile financial service payments need a provider and transaction ID');
  }
}

/** Collects a customer's outstanding balance against a completed sale. */
async function paySale({ saleId, payment, user }) {
  assertMethod(payment);
  return withTransaction(async (session) => {
    const sale = await Sale.findById(saleId, null, sess(session));
    if (!sale) throw ApiError.notFound('Sale not found');
    if (sale.status !== 'completed') throw ApiError.conflict('Payments can only be recorded against completed sales');
    const due = round2(sale.grandTotal - sale.amountPaid);
    if (due <= 0) throw ApiError.conflict('This sale is already fully paid');
    if (payment.amount > due + 1e-9) throw ApiError.unprocessable(`Amount exceeds the balance due (${due.toFixed(2)})`);

    const [doc] = await Payment.create([{
      type: 'sale', sale: sale._id, customer: sale.customer, method: payment.method, provider: payment.provider,
      reference: payment.reference, amount: payment.amount, note: payment.note, createdBy: user._id,
    }], sess(session));

    sale.amountPaid = round2(sale.amountPaid + payment.amount);
    sale.paymentStatus = sale.amountPaid >= sale.grandTotal ? 'paid' : 'partial';
    await sale.save(sess(session));
    if (sale.customer) {
      await Customer.updateOne({ _id: sale.customer }, { $inc: { dueBalance: -payment.amount } }, sess(session));
    }
    return doc;
  });
}

/**
 * Pays a supplier, optionally against one purchase.
 * Liability is recognised when a purchase is received; advances paid before receipt only
 * raise the purchase's amountPaid and are netted off at receipt time.
 */
async function paySupplier({ supplierId, purchaseId, payment, user }) {
  assertMethod(payment);
  return withTransaction(async (session) => {
    const supplier = await Supplier.findOne({ _id: supplierId, isDeleted: false }, null, sess(session));
    if (!supplier) throw ApiError.notFound('Supplier not found');

    let purchase = null;
    let reducesOutstanding = true;
    if (purchaseId) {
      purchase = await Purchase.findById(purchaseId, null, sess(session));
      if (!purchase || String(purchase.supplier) !== String(supplier._id)) throw ApiError.notFound('Purchase not found for this supplier');
      if (purchase.status === 'cancelled') throw ApiError.conflict('Cannot pay a cancelled purchase');
      const due = round2(purchase.totalAmount - purchase.amountPaid);
      if (due <= 0) throw ApiError.conflict('This purchase is already fully paid');
      if (payment.amount > due + 1e-9) throw ApiError.unprocessable(`Amount exceeds the purchase balance (${due.toFixed(2)})`);
      reducesOutstanding = purchase.status === 'received';
    } else if (payment.amount > supplier.outstandingBalance + 1e-9) {
      throw ApiError.unprocessable(`Amount exceeds the outstanding balance (${supplier.outstandingBalance.toFixed(2)})`);
    }

    const [doc] = await Payment.create([{
      type: purchase ? 'purchase' : 'supplier_payment', purchase: purchase && purchase._id, supplier: supplier._id,
      method: payment.method, provider: payment.provider, reference: payment.reference, amount: payment.amount,
      note: payment.note, createdBy: user._id,
    }], sess(session));

    if (purchase) {
      purchase.amountPaid = round2(purchase.amountPaid + payment.amount);
      purchase.paymentStatus = purchase.amountPaid >= purchase.totalAmount ? 'paid' : 'partial';
      await purchase.save(sess(session));
    }
    if (reducesOutstanding) {
      supplier.outstandingBalance = round2(supplier.outstandingBalance - payment.amount);
      await supplier.save(sess(session));
    }
    return doc;
  });
}

module.exports = { paySale, paySupplier };
