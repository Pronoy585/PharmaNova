const Medicine = require('../models/Medicine');
const MedicineBatch = require('../models/MedicineBatch');
const MedicineCategory = require('../models/MedicineCategory');
const Customer = require('../models/Customer');
const Sale = require('../models/Sale');
const SaleItem = require('../models/SaleItem');
const PharmacySetting = require('../models/PharmacySetting');
const { round2, resolveRange, startOfDay, endOfDay, zonedParts, zonedMidnight } = require('../utils/helpers');

const DAY = 86400000;
const pad2 = (n) => String(n).padStart(2, '0');

/** Aggregates completed sales into buckets ('hour' | 'day' | 'month') within [start,end]. */
async function salesSeries(start, end, unit, tz) {
  const format = { hour: '%Y-%m-%d %H:00', day: '%Y-%m-%d', month: '%Y-%m' }[unit];
  const rows = await Sale.aggregate([
    { $match: { status: 'completed', completedAt: { $gte: start, $lte: end } } },
    {
      $group: {
        _id: { $dateToString: { format, date: '$completedAt', timezone: tz } },
        sales: { $sum: '$grandTotal' },
        orders: { $sum: 1 },
        profit: { $sum: { $subtract: [{ $subtract: ['$subtotal', '$discountAmount'] }, '$costOfGoods'] } },
      },
    },
  ]);
  const map = new Map(rows.map((r) => [r._id, r]));

  // Fill gaps so charts always have a continuous axis
  const out = [];
  const push = (key, label) => {
    const r = map.get(key);
    out.push({ key, label, sales: round2(r ? r.sales : 0), orders: r ? r.orders : 0, profit: round2(r ? r.profit : 0) });
  };
  const s = zonedParts(start, tz);
  if (unit === 'hour') {
    const p = s;
    for (let h = 0; h < 24; h += 1) push(`${p.y}-${pad2(p.m)}-${pad2(p.d)} ${pad2(h)}:00`, `${pad2(h)}:00`);
  } else if (unit === 'day') {
    let cursor = zonedMidnight(s.y, s.m, s.d, tz);
    while (cursor <= end) {
      const p = zonedParts(new Date(cursor.getTime() + 3 * 3600000), tz);
      const key = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
      push(key, `${pad2(p.d)}/${pad2(p.m)}`);
      cursor = zonedMidnight(p.y, p.m, p.d + 1, tz);
    }
  } else {
    const e = zonedParts(end, tz);
    let y = s.y; let m = s.m;
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    while (y < e.y || (y === e.y && m <= e.m)) {
      push(`${y}-${pad2(m)}`, `${MONTHS[m - 1]}${y !== e.y || s.y !== e.y ? ` ${String(y).slice(2)}` : ''}`);
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
  }
  return out;
}

async function sumSales(start, end) {
  const [r] = await Sale.aggregate([
    { $match: { status: 'completed', completedAt: { $gte: start, $lte: end } } },
    { $group: { _id: null, total: { $sum: '$grandTotal' }, count: { $sum: 1 }, profit: { $sum: { $subtract: [{ $subtract: ['$subtotal', '$discountAmount'] }, '$costOfGoods'] } } } },
  ]);
  return { total: round2(r ? r.total : 0), count: r ? r.count : 0, profit: round2(r ? r.profit : 0) };
}

async function getDashboard({ range = 'month', from, to }) {
  const settings = await PharmacySetting.get();
  const tz = settings.timezone;
  const now = new Date();
  const { start, end } = resolveRange(range, from, to, tz);
  const soon = new Date(now.getTime() + settings.expiryAlertDays * DAY);
  const activeMed = { isDeleted: false };

  const [
    totalProducts, unitsAgg, lowStock, outOfStock, totalCustomers,
    inRange, today, ordersInRange, expiringAgg, expiredAgg,
  ] = await Promise.all([
    Medicine.countDocuments(activeMed),
    Medicine.aggregate([{ $match: activeMed }, { $group: { _id: null, units: { $sum: '$stockQuantity' } } }]),
    Medicine.countDocuments({ ...activeMed, stockQuantity: { $gt: 0 }, $expr: { $lte: ['$stockQuantity', '$minStockLevel'] } }),
    Medicine.countDocuments({ ...activeMed, stockQuantity: 0 }),
    Customer.countDocuments({ isDeleted: false }),
    sumSales(start, end),
    sumSales(startOfDay(now, tz), endOfDay(now, tz)),
    Sale.countDocuments({ createdAt: { $gte: start, $lte: end } }),
    MedicineBatch.aggregate([
      { $match: { status: 'active', quantity: { $gt: 0 }, expiryDate: { $gt: now, $lte: soon } } },
      { $group: { _id: '$medicine' } }, { $count: 'n' },
    ]),
    MedicineBatch.aggregate([
      { $match: { status: 'active', quantity: { $gt: 0 }, expiryDate: { $lte: now } } },
      { $group: { _id: '$medicine' } }, { $count: 'n' },
    ]),
  ]);

  const inStock = totalProducts - lowStock - outOfStock;
  const expiring = expiringAgg[0] ? expiringAgg[0].n : 0;
  const expired = expiredAgg[0] ? expiredAgg[0].n : 0;

  // Trend for the selected range
  const spanDays = (end - start) / DAY;
  const unit = range === 'today' ? 'hour' : spanDays > 92 ? 'month' : 'day';

  const nowP = zonedParts(now, tz);
  const weekStart = zonedMidnight(nowP.y, nowP.m, nowP.d - 6, tz);
  const monthStart = zonedMidnight(nowP.y, nowP.m, 1, tz);
  const yearStart = zonedMidnight(nowP.y, 1, 1, tz);
  const [trend, weekly, monthly, yearly] = await Promise.all([
    salesSeries(start, end, unit, tz),
    salesSeries(weekStart, endOfDay(now, tz), 'day', tz),
    salesSeries(monthStart, endOfDay(now, tz), 'day', tz),
    salesSeries(yearStart, endOfDay(now, tz), 'month', tz),
  ]);

  // Top selling medicines (completed sales in range)
  const top = await SaleItem.aggregate([
    { $lookup: { from: Sale.collection.name, localField: 'sale', foreignField: '_id', as: 's' } },
    { $unwind: '$s' },
    { $match: { 's.status': 'completed', 's.completedAt': { $gte: start, $lte: end } } },
    { $group: { _id: '$medicine', name: { $first: '$medicineName' }, quantity: { $sum: '$quantity' }, revenue: { $sum: '$lineTotal' } } },
    { $sort: { quantity: -1 } },
    { $limit: 8 },
  ]);

  // Categories: product count, stock units + change vs 7 days ago (based on creation / deletion dates)
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  const [categories, catNow, catAgo] = await Promise.all([
    MedicineCategory.find({ isDeleted: false }).sort({ name: 1 }).lean(),
    Medicine.aggregate([
      { $match: activeMed },
      { $group: { _id: '$category', products: { $sum: 1 }, units: { $sum: '$stockQuantity' }, value: { $sum: { $multiply: ['$stockQuantity', '$purchasePrice'] } } } },
    ]),
    Medicine.aggregate([
      { $match: { createdAt: { $lte: weekAgo }, $or: [{ isDeleted: false }, { deletedAt: { $gt: weekAgo } }] } },
      { $group: { _id: '$category', products: { $sum: 1 } } },
    ]),
  ]);
  const nowMap = new Map(catNow.map((c) => [String(c._id), c]));
  const agoMap = new Map(catAgo.map((c) => [String(c._id), c.products]));
  const categoryStats = categories.map((c) => {
    const n = nowMap.get(String(c._id)) || { products: 0, units: 0, value: 0 };
    const before = agoMap.get(String(c._id)) || 0;
    const change = before > 0 ? round2(((n.products - before) / before) * 100) : n.products > 0 ? 100 : 0;
    return { _id: c._id, name: c.name, icon: c.icon, products: n.products, units: n.units, stockValue: round2(n.value), change };
  });

  return {
    range: { key: range, from: start, to: end, unit },
    stats: {
      totalProducts,
      totalMedicines: unitsAgg[0] ? unitsAgg[0].units : 0, // units on hand
      lowStock, outOfStock, inStock,
      totalSales: inRange.count,
      salesAmount: inRange.total,
      todaySales: today.total,
      todayOrders: today.count,
      totalCustomers,
      totalOrders: ordersInRange,
      expiringMedicines: expiring,
      expiredMedicines: expired,
      totalRevenue: inRange.total,
      grossProfit: inRange.profit,
    },
    charts: {
      trend, weekly, monthly, yearly,
      categoryDistribution: categoryStats.filter((c) => c.products > 0).map((c) => ({ name: c.name, value: c.products, units: c.units })),
      topSelling: top.map((t) => ({ medicineId: t._id, name: t.name, quantity: t.quantity, revenue: round2(t.revenue) })),
      stockOverview: [
        { name: 'In stock', value: Math.max(inStock, 0) },
        { name: 'Low stock', value: lowStock },
        { name: 'Out of stock', value: outOfStock },
        { name: 'Expiring soon', value: expiring },
        { name: 'Expired', value: expired },
      ],
    },
    categories: categoryStats,
  };
}

module.exports = { getDashboard, salesSeries };
