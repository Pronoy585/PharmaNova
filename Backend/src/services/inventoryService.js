const Medicine = require('../models/Medicine');
const MedicineBatch = require('../models/MedicineBatch');
const InventoryTransaction = require('../models/InventoryTransaction');
const ApiError = require('../utils/ApiError');
const { round2, sess } = require('../utils/helpers');
const { scheduleSync } = require('./notificationService');

const DEFAULT_LOCATION = 'Main Store';

/**
 * Recomputes the sellable stock (active, non-expired batches) of a medicine and the
 * informational "next expiry / batch" fields. Returns the new sellable quantity.
 */
async function recalcMedicine(medicineId, session) {
  const now = new Date();
  const batches = await MedicineBatch.find(
    { medicine: medicineId, status: 'active', quantity: { $gt: 0 }, expiryDate: { $gt: now } },
    null,
    sess(session)
  ).sort({ expiryDate: 1 }).lean();

  const total = batches.reduce((s, b) => s + b.quantity, 0);
  const next = batches[0];
  await Medicine.updateOne(
    { _id: medicineId },
    {
      $set: {
        stockQuantity: total,
        ...(next ? { expiryDate: next.expiryDate, batchNumber: next.batchNumber } : {}),
      },
    },
    sess(session)
  );
  return total;
}

async function logTx(data, session) {
  const [doc] = await InventoryTransaction.create([data], sess(session));
  return doc;
}

/** Adds units to a batch (creating it if needed) and records the movement. */
async function addStock({
  medicineId, batchNumber, quantity, purchasePrice, manufacturingDate, expiryDate, supplier, purchase,
  location = DEFAULT_LOCATION, type = 'stock_in', reason, reference, refModel, refId, user, session,
  allowExpired = false,
}) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw ApiError.unprocessable('Quantity must be a positive whole number');
  if (!allowExpired && new Date(expiryDate) <= new Date()) {
    throw ApiError.unprocessable('Cannot add stock with an expiry date in the past');
  }
  const medicine = await Medicine.findOne({ _id: medicineId, isDeleted: false }, null, sess(session));
  if (!medicine) throw ApiError.notFound('Medicine not found');

  const bn = String(batchNumber).trim().toUpperCase();
  let batch = await MedicineBatch.findOne({ medicine: medicineId, batchNumber: bn, location }, null, sess(session));
  const cost = purchasePrice != null ? Number(purchasePrice) : medicine.purchasePrice;

  if (batch) {
    if (new Date(batch.expiryDate).getTime() !== new Date(expiryDate).getTime()) {
      throw ApiError.conflict(`Batch ${bn} already exists with a different expiry date`);
    }
    const oldQty = batch.quantity;
    batch.purchasePrice = round2((oldQty * batch.purchasePrice + quantity * cost) / (oldQty + quantity)); // weighted average
    batch.quantity = oldQty + quantity;
    batch.initialQuantity += quantity;
    if (batch.status === 'disposed') batch.status = 'active';
    await batch.save(sess(session));
  } else {
    [batch] = await MedicineBatch.create([{
      medicine: medicineId, batchNumber: bn, location, quantity, initialQuantity: quantity,
      purchasePrice: cost, manufacturingDate, expiryDate, supplier, purchase,
    }], sess(session));
  }

  const balance = await recalcMedicine(medicineId, session);
  await logTx({
    medicine: medicineId, batch: batch._id, batchNumber: bn, type, quantity, balanceAfter: balance,
    unitCost: cost, reason, reference, refModel, refId, toLocation: location, performedBy: user && user._id,
  }, session);
  scheduleSync();
  return batch;
}

/**
 * FEFO deduction for sales: takes stock from the earliest-expiring non-expired batches.
 * Uses conditional updates so stock can never go negative, even under concurrency.
 * Returns the allocations used.
 */
async function deductFEFO({ medicineId, quantity, type = 'sale', reason, reference, refModel, refId, user, session }) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw ApiError.unprocessable('Quantity must be a positive whole number');
  const medicine = await Medicine.findOne({ _id: medicineId, isDeleted: false }, 'name', sess(session)).lean();
  if (!medicine) throw ApiError.notFound('Medicine not found');

  const now = new Date();
  const batches = await MedicineBatch.find(
    { medicine: medicineId, status: 'active', quantity: { $gt: 0 }, expiryDate: { $gt: now } },
    null,
    sess(session)
  ).sort({ expiryDate: 1, createdAt: 1 });

  const available = batches.reduce((s, b) => s + b.quantity, 0);
  if (available < quantity) {
    throw ApiError.unprocessable(
      available === 0
        ? `${medicine.name} is out of stock (expired batches cannot be sold)`
        : `Insufficient stock for ${medicine.name}: requested ${quantity}, available ${available}`
    );
  }

  let remaining = quantity;
  const allocations = [];
  for (const b of batches) {
    if (remaining === 0) break;
    const take = Math.min(b.quantity, remaining);
    const updated = await MedicineBatch.findOneAndUpdate(
      { _id: b._id, quantity: { $gte: take } },
      { $inc: { quantity: -take } },
      { returnDocument: 'after', ...sess(session) }
    );
    if (!updated) throw ApiError.conflict(`Stock for ${medicine.name} changed while processing, please retry`);
    allocations.push({ batch: b._id, batchNumber: b.batchNumber, quantity: take, costPrice: b.purchasePrice, expiryDate: b.expiryDate });
    remaining -= take;
  }

  const balance = await recalcMedicine(medicineId, session);
  for (const a of allocations) {
    await logTx({
      medicine: medicineId, batch: a.batch, batchNumber: a.batchNumber, type, quantity: -a.quantity,
      balanceAfter: balance, unitCost: a.costPrice, reason, reference, refModel, refId, performedBy: user && user._id,
    }, session);
  }
  scheduleSync();
  return allocations;
}

/** Puts units back into the exact batches they were taken from (refunds). */
async function restoreAllocations({ medicineId, allocations, reference, refModel, refId, user, reason, session }) {
  for (const a of allocations) {
    const batch = await MedicineBatch.findByIdAndUpdate(a.batch, { $inc: { quantity: a.quantity } }, { returnDocument: 'after', ...sess(session) });
    if (!batch) throw ApiError.notFound(`Batch ${a.batchNumber} no longer exists`);
  }
  const balance = await recalcMedicine(medicineId, session);
  for (const a of allocations) {
    await logTx({
      medicine: medicineId, batch: a.batch, batchNumber: a.batchNumber, type: 'sale_return', quantity: a.quantity,
      balanceAfter: balance, unitCost: a.costPrice, reason, reference, refModel, refId, performedBy: user && user._id,
    }, session);
  }
  scheduleSync();
}

/** Manual stock out from one specific batch (damage, expired disposal, internal use…). */
async function removeFromBatch({ batchId, quantity, type = 'stock_out', reason, user, session }) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw ApiError.unprocessable('Quantity must be a positive whole number');
  const batch = await MedicineBatch.findById(batchId, null, sess(session));
  if (!batch) throw ApiError.notFound('Batch not found');
  const updated = await MedicineBatch.findOneAndUpdate(
    { _id: batchId, quantity: { $gte: quantity } },
    { $inc: { quantity: -quantity } },
    { returnDocument: 'after', ...sess(session) }
  );
  if (!updated) throw ApiError.unprocessable(`Cannot remove ${quantity} units: only ${batch.quantity} in batch ${batch.batchNumber}`);
  if (updated.quantity === 0 && type === 'expired_disposal') {
    await MedicineBatch.updateOne({ _id: batchId }, { status: 'disposed' }, sess(session));
  }
  const balance = await recalcMedicine(batch.medicine, session);
  await logTx({
    medicine: batch.medicine, batch: batch._id, batchNumber: batch.batchNumber, type, quantity: -quantity,
    balanceAfter: balance, unitCost: batch.purchasePrice, reason, performedBy: user && user._id,
  }, session);
  scheduleSync();
  return updated;
}

/** Sets a batch to a counted quantity (stock-take correction). */
async function adjustBatch({ batchId, newQuantity, reason, user, session }) {
  if (!Number.isInteger(newQuantity) || newQuantity < 0) throw ApiError.unprocessable('Quantity must be zero or a positive whole number');
  const batch = await MedicineBatch.findById(batchId, null, sess(session));
  if (!batch) throw ApiError.notFound('Batch not found');
  const delta = newQuantity - batch.quantity;
  if (delta === 0) throw ApiError.unprocessable('New quantity equals current quantity');
  batch.quantity = newQuantity;
  await batch.save(sess(session));
  const balance = await recalcMedicine(batch.medicine, session);
  await logTx({
    medicine: batch.medicine, batch: batch._id, batchNumber: batch.batchNumber, type: 'adjustment', quantity: delta,
    balanceAfter: balance, unitCost: batch.purchasePrice, reason, performedBy: user && user._id,
  }, session);
  scheduleSync();
  return batch;
}

/** Moves units of a batch to another storage location (e.g. Main Store → Sales Floor). */
async function transferBatch({ batchId, quantity, toLocation, reason, user, session }) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw ApiError.unprocessable('Quantity must be a positive whole number');
  const src = await MedicineBatch.findById(batchId, null, sess(session));
  if (!src) throw ApiError.notFound('Batch not found');
  const dest = String(toLocation).trim();
  if (!dest) throw ApiError.unprocessable('Destination location is required');
  if (dest.toLowerCase() === src.location.toLowerCase()) throw ApiError.unprocessable('Destination must differ from the source location');

  const updated = await MedicineBatch.findOneAndUpdate(
    { _id: batchId, quantity: { $gte: quantity } },
    { $inc: { quantity: -quantity } },
    { returnDocument: 'after', ...sess(session) }
  );
  if (!updated) throw ApiError.unprocessable(`Cannot transfer ${quantity} units: only ${src.quantity} in batch ${src.batchNumber}`);

  let target = await MedicineBatch.findOne({ medicine: src.medicine, batchNumber: src.batchNumber, location: dest }, null, sess(session));
  if (target) {
    target.quantity += quantity;
    target.initialQuantity += quantity;
    await target.save(sess(session));
  } else {
    [target] = await MedicineBatch.create([{
      medicine: src.medicine, batchNumber: src.batchNumber, location: dest, quantity, initialQuantity: quantity,
      purchasePrice: src.purchasePrice, manufacturingDate: src.manufacturingDate, expiryDate: src.expiryDate,
      supplier: src.supplier, status: src.status,
    }], sess(session));
  }

  const balance = await recalcMedicine(src.medicine, session);
  await logTx({
    medicine: src.medicine, batch: src._id, batchNumber: src.batchNumber, type: 'transfer_out', quantity: -quantity,
    balanceAfter: balance, unitCost: src.purchasePrice, reason, fromLocation: src.location, toLocation: dest, performedBy: user && user._id,
  }, session);
  await logTx({
    medicine: src.medicine, batch: target._id, batchNumber: src.batchNumber, type: 'transfer_in', quantity,
    balanceAfter: balance, unitCost: src.purchasePrice, reason, fromLocation: src.location, toLocation: dest, performedBy: user && user._id,
  }, session);
  return { from: updated, to: target };
}

/** Recomputes sellable stock for every medicine (run on boot / hourly so expiry is reflected). */
async function recalcAll() {
  const ids = await Medicine.find({ isDeleted: false }).distinct('_id');
  for (const id of ids) await recalcMedicine(id);
  return ids.length;
}

module.exports = {
  DEFAULT_LOCATION, recalcMedicine, recalcAll, addStock, deductFEFO, restoreAllocations,
  removeFromBatch, adjustBatch, transferBatch,
};
