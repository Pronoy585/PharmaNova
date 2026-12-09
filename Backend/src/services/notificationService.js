const Notification = require('../models/Notification');
const Medicine = require('../models/Medicine');
const MedicineBatch = require('../models/MedicineBatch');
const PharmacySetting = require('../models/PharmacySetting');
const env = require('../config/env');

const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);

/** Creates a notification once per dedupeKey (idempotent). */
async function createOnce(data) {
  try {
    const res = await Notification.updateOne({ dedupeKey: data.dedupeKey }, { $setOnInsert: data }, { upsert: true });
    return res.upsertedCount > 0;
  } catch (err) {
    if (err.code === 11000) return false;
    throw err;
  }
}

/** Fire-and-forget informational notification (new sale, purchase, system alert). */
async function notify({ type, severity = 'info', title, message, link, dedupeKey }) {
  try {
    if (dedupeKey) return await createOnce({ type, severity, title, message, link, dedupeKey });
    await Notification.create({ type, severity, title, message, link });
    return true;
  } catch (err) {
    console.error('[notify] failed:', err.message);
    return false;
  }
}

/**
 * Scans stock and expiry and raises low-stock / out-of-stock / expiring / expired alerts.
 * Safe to call repeatedly — duplicates are suppressed with dedupe keys.
 */
async function syncAlerts() {
  const settings = await PharmacySetting.get();
  const now = new Date();
  const soon = new Date(now.getTime() + settings.expiryAlertDays * 86400000);
  const today = dayKey(now);
  let created = 0;

  const low = await Medicine.find({
    isDeleted: false,
    stockQuantity: { $gt: 0 },
    $expr: { $lte: ['$stockQuantity', '$minStockLevel'] },
  }).select('name stockQuantity minStockLevel').limit(200).lean();
  for (const m of low) {
    if (await createOnce({
      type: 'low_stock', severity: 'warning', title: 'Low stock',
      message: `${m.name} is running low (${m.stockQuantity} left, minimum ${m.minStockLevel}).`,
      link: `/products?search=${encodeURIComponent(m.name)}`, dedupeKey: `low_stock:${m._id}:${today}`,
    })) created += 1;
  }

  const out = await Medicine.find({ isDeleted: false, stockQuantity: 0 }).select('name').limit(200).lean();
  for (const m of out) {
    if (await createOnce({
      type: 'out_of_stock', severity: 'danger', title: 'Out of stock',
      message: `${m.name} is out of stock.`, link: `/products?search=${encodeURIComponent(m.name)}`,
      dedupeKey: `out_of_stock:${m._id}:${today}`,
    })) created += 1;
  }

  const expiring = await MedicineBatch.find({ status: 'active', quantity: { $gt: 0 }, expiryDate: { $gte: now, $lte: soon } })
    .populate('medicine', 'name').limit(200).lean();
  for (const b of expiring) {
    if (!b.medicine) continue;
    if (await createOnce({
      type: 'expiring_soon', severity: 'warning', title: 'Expiring soon',
      message: `${b.medicine.name} batch ${b.batchNumber} expires on ${dayKey(b.expiryDate)} (${b.quantity} units).`,
      link: '/inventory', dedupeKey: `expiring:${b._id}`,
    })) created += 1;
  }

  const expired = await MedicineBatch.find({ status: 'active', quantity: { $gt: 0 }, expiryDate: { $lt: now } })
    .populate('medicine', 'name').limit(200).lean();
  for (const b of expired) {
    if (!b.medicine) continue;
    if (await createOnce({
      type: 'expired', severity: 'danger', title: 'Medicine expired',
      message: `${b.medicine.name} batch ${b.batchNumber} expired on ${dayKey(b.expiryDate)} (${b.quantity} units still on hand).`,
      link: '/inventory', dedupeKey: `expired:${b._id}`,
    })) created += 1;
  }
  return created;
}

let timer = null;
/** Debounced background sync after stock changes (disabled in tests; they call syncAlerts directly). */
function scheduleSync() {
  if (env.isTest || timer) return;
  timer = setTimeout(async () => {
    timer = null;
    try { await syncAlerts(); } catch (err) { console.error('[alerts] sync failed:', err.message); }
  }, 2000);
  timer.unref();
}

module.exports = { notify, createOnce, syncAlerts, scheduleSync };
