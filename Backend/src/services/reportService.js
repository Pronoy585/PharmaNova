const Medicine = require('../models/Medicine');
const MedicineBatch = require('../models/MedicineBatch');
const Customer = require('../models/Customer');
const Supplier = require('../models/Supplier');
const Purchase = require('../models/Purchase');
const Sale = require('../models/Sale');
const Expense = require('../models/Expense');
const PharmacySetting = require('../models/PharmacySetting');
const ApiError = require('../utils/ApiError');
const { round2, resolveRange, zonedParts, zonedMidnight } = require('../utils/helpers');

const REPORT_TYPES = [
  'sales-daily', 'sales-weekly', 'sales-monthly', 'sales-yearly', 'purchases', 'inventory',
  'expiry', 'profit-loss', 'customers', 'suppliers', 'expenses',
];

const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const money = (n) => round2(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function defaultRange(type, query, tz) {
  if (query.range || (query.from && query.to)) return resolveRange(query.range || 'custom', query.from, query.to, tz);
  const now = new Date();
  const p = zonedParts(now, tz);
  const end = resolveRange('today', null, null, tz).end;
  switch (type) {
    case 'sales-weekly': return { start: zonedMidnight(p.y, p.m, p.d - 7 * 12, tz), end };
    case 'sales-monthly': return { start: zonedMidnight(p.y, p.m - 11, 1, tz), end };
    case 'sales-yearly': return { start: zonedMidnight(p.y - 4, 1, 1, tz), end };
    default: return { start: zonedMidnight(p.y, p.m, p.d - 29, tz), end };
  }
}

async function salesReport(type, { start, end }, tz) {
  const dateOf = '$completedAt';
  let id;
  let label;
  if (type === 'sales-daily') { id = { $dateToString: { format: '%Y-%m-%d', date: dateOf, timezone: tz } }; label = 'Day'; }
  else if (type === 'sales-weekly') { id = { y: { $isoWeekYear: { date: dateOf, timezone: tz } }, w: { $isoWeek: { date: dateOf, timezone: tz } } }; label = 'Week'; }
  else if (type === 'sales-monthly') { id = { $dateToString: { format: '%Y-%m', date: dateOf, timezone: tz } }; label = 'Month'; }
  else { id = { $dateToString: { format: '%Y', date: dateOf, timezone: tz } }; label = 'Year'; }

  const raw = await Sale.aggregate([
    { $match: { status: 'completed', completedAt: { $gte: start, $lte: end } } },
    {
      $group: {
        _id: id, orders: { $sum: 1 }, subtotal: { $sum: '$subtotal' }, discount: { $sum: '$discountAmount' },
        tax: { $sum: '$taxAmount' }, total: { $sum: '$grandTotal' }, cogs: { $sum: '$costOfGoods' },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  const rows = raw.map((r) => {
    const period = typeof r._id === 'object' ? `${r._id.y}-W${String(r._id.w).padStart(2, '0')}` : r._id;
    return {
      period, orders: r.orders, subtotal: round2(r.subtotal), discount: round2(r.discount), tax: round2(r.tax),
      total: round2(r.total), cogs: round2(r.cogs), profit: round2(r.subtotal - r.discount - r.cogs),
    };
  });
  rows.sort((a, b) => String(a.period).localeCompare(String(b.period)));

  const sum = (k) => round2(rows.reduce((s, r) => s + r[k], 0));
  return {
    title: `${label}ly Sales Report`.replace('Dayly', 'Daily'),
    subtitle: `${iso(start)} to ${iso(end)} · completed sales (refunded sales excluded)`,
    columns: [
      { key: 'period', label }, { key: 'orders', label: 'Orders', type: 'number' },
      { key: 'subtotal', label: 'Gross sales', type: 'money' }, { key: 'discount', label: 'Discounts', type: 'money' },
      { key: 'tax', label: 'Tax', type: 'money' }, { key: 'total', label: 'Total', type: 'money' },
      { key: 'cogs', label: 'Cost of goods', type: 'money' }, { key: 'profit', label: 'Gross profit', type: 'money' },
    ],
    rows,
    summary: { Orders: sum('orders'), 'Gross sales': money(sum('subtotal')), Discounts: money(sum('discount')), 'Total collected': money(sum('total')), 'Gross profit': money(sum('profit')) },
  };
}

async function purchasesReport({ start, end }) {
  const list = await Purchase.find({ createdAt: { $gte: start, $lte: end }, status: { $ne: 'cancelled' } })
    .populate('supplier', 'name').sort({ createdAt: -1 }).lean();
  const rows = list.map((p) => ({
    date: p.createdAt, po: p.poNumber, supplier: p.supplier ? p.supplier.name : '—', status: p.status,
    total: p.totalAmount, paid: p.amountPaid, due: round2(p.totalAmount - p.amountPaid),
  }));
  return {
    title: 'Purchase Report', subtitle: `${iso(start)} to ${iso(end)} · cancelled purchases excluded`,
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'po', label: 'PO number' }, { key: 'supplier', label: 'Supplier' },
      { key: 'status', label: 'Status' }, { key: 'total', label: 'Total', type: 'money' },
      { key: 'paid', label: 'Paid', type: 'money' }, { key: 'due', label: 'Due', type: 'money' },
    ],
    rows,
    summary: { Purchases: rows.length, 'Total value': money(rows.reduce((s, r) => s + r.total, 0)), 'Total paid': money(rows.reduce((s, r) => s + r.paid, 0)) },
  };
}

async function inventoryReport() {
  const meds = await Medicine.find({ isDeleted: false }).populate('category', 'name').sort({ name: 1 }).lean();
  const rows = meds.map((m) => ({
    id: m.medicineId, name: `${m.name}${m.strength ? ` ${m.strength}` : ''}`, category: m.category ? m.category.name : '—',
    stock: m.stockQuantity, min: m.minStockLevel, cost: m.purchasePrice, price: m.sellingPrice,
    costValue: round2(m.stockQuantity * m.purchasePrice), retailValue: round2(m.stockQuantity * m.sellingPrice),
    status: m.stockQuantity === 0 ? 'Out of stock' : m.stockQuantity <= m.minStockLevel ? 'Low stock' : 'In stock',
  }));
  return {
    title: 'Inventory Report', subtitle: `Snapshot ${iso(new Date())} · sellable (non-expired) units`,
    columns: [
      { key: 'id', label: 'ID' }, { key: 'name', label: 'Medicine' }, { key: 'category', label: 'Category' },
      { key: 'stock', label: 'Stock', type: 'number' }, { key: 'min', label: 'Min', type: 'number' },
      { key: 'cost', label: 'Unit cost', type: 'money' }, { key: 'price', label: 'Unit price', type: 'money' },
      { key: 'costValue', label: 'Stock cost value', type: 'money' }, { key: 'retailValue', label: 'Retail value', type: 'money' },
      { key: 'status', label: 'Status' },
    ],
    rows,
    summary: {
      Products: rows.length, 'Units in stock': rows.reduce((s, r) => s + r.stock, 0),
      'Stock value (cost)': money(rows.reduce((s, r) => s + r.costValue, 0)), 'Stock value (retail)': money(rows.reduce((s, r) => s + r.retailValue, 0)),
    },
  };
}

async function expiryReport(settings, query) {
  const days = Number(query.days) || settings.expiryAlertDays;
  const now = new Date();
  const limit = new Date(now.getTime() + days * 86400000);
  const batches = await MedicineBatch.find({ status: 'active', quantity: { $gt: 0 }, expiryDate: { $lte: limit } })
    .populate('medicine', 'name strength').sort({ expiryDate: 1 }).lean();
  const rows = batches.filter((b) => b.medicine).map((b) => ({
    medicine: `${b.medicine.name}${b.medicine.strength ? ` ${b.medicine.strength}` : ''}`, batch: b.batchNumber, location: b.location,
    quantity: b.quantity, expiry: b.expiryDate, daysLeft: Math.ceil((b.expiryDate - now) / 86400000),
    status: b.expiryDate <= now ? 'Expired' : 'Expiring soon', costValue: round2(b.quantity * b.purchasePrice),
  }));
  return {
    title: 'Expiry Report', subtitle: `Batches expired or expiring within ${days} days`,
    columns: [
      { key: 'medicine', label: 'Medicine' }, { key: 'batch', label: 'Batch' }, { key: 'location', label: 'Location' },
      { key: 'quantity', label: 'Qty', type: 'number' }, { key: 'expiry', label: 'Expiry', type: 'date' },
      { key: 'daysLeft', label: 'Days left', type: 'number' }, { key: 'status', label: 'Status' }, { key: 'costValue', label: 'Cost value', type: 'money' },
    ],
    rows,
    summary: {
      'Expired batches': rows.filter((r) => r.status === 'Expired').length, 'Expiring batches': rows.filter((r) => r.status !== 'Expired').length,
      'Value at risk (cost)': money(rows.reduce((s, r) => s + r.costValue, 0)),
    },
  };
}

/**
 * Profit & loss, accounted on a timeline basis:
 *  - sales are recognised when completed, refunds when refunded (their revenue and COGS reverse then)
 *  - gross profit = net sales (after discounts & refunds, excluding tax) − cost of goods actually sold (batch cost)
 *  - net profit   = gross profit − operating expenses
 */
async function profitLossReport({ start, end }) {
  const grp = { _id: null, subtotal: { $sum: '$subtotal' }, discount: { $sum: '$discountAmount' }, tax: { $sum: '$taxAmount' }, cogs: { $sum: '$costOfGoods' }, count: { $sum: 1 } };
  const [sold] = await Sale.aggregate([{ $match: { status: { $in: ['completed', 'refunded'] }, completedAt: { $gte: start, $lte: end } } }, { $group: grp }]);
  const [refunded] = await Sale.aggregate([{ $match: { status: 'refunded', refundedAt: { $gte: start, $lte: end } } }, { $group: grp }]);
  const [exp] = await Expense.aggregate([{ $match: { date: { $gte: start, $lte: end } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]);

  const s = sold || { subtotal: 0, discount: 0, tax: 0, cogs: 0, count: 0 };
  const r = refunded || { subtotal: 0, discount: 0, tax: 0, cogs: 0, count: 0 };
  const grossSales = round2(s.subtotal);
  const discounts = round2(s.discount);
  const refundValue = round2(r.subtotal - r.discount);
  const netSales = round2(grossSales - discounts - refundValue);
  const cogs = round2(s.cogs - r.cogs);
  const grossProfit = round2(netSales - cogs);
  const expenses = round2(exp ? exp.total : 0);
  const netProfit = round2(grossProfit - expenses);
  const margin = netSales > 0 ? round2((grossProfit / netSales) * 100) : 0;

  const rows = [
    { line: 'Gross sales (before discounts)', amount: grossSales },
    { line: 'Less: discounts given', amount: -discounts },
    { line: 'Less: refunds (net of discounts)', amount: -refundValue },
    { line: 'Net sales', amount: netSales },
    { line: 'Less: cost of goods sold (batch cost)', amount: -cogs },
    { line: 'GROSS PROFIT', amount: grossProfit },
    { line: 'Less: operating expenses', amount: -expenses },
    { line: 'NET PROFIT', amount: netProfit },
  ];
  return {
    title: 'Profit & Loss Report', subtitle: `${iso(start)} to ${iso(end)} · tax collected (${money(s.tax - r.tax)}) is excluded from revenue`,
    columns: [{ key: 'line', label: 'Line item' }, { key: 'amount', label: 'Amount', type: 'money' }],
    rows,
    summary: { 'Gross profit': money(grossProfit), 'Gross margin': `${margin}%`, 'Net profit': money(netProfit) },
    totals: { grossSales, discounts, refunds: refundValue, netSales, cogs, grossProfit, expenses, netProfit, grossMarginPct: margin },
  };
}

async function customersReport() {
  const list = await Customer.find({ isDeleted: false }).sort({ totalPurchaseAmount: -1 }).lean();
  return {
    title: 'Customer Report', subtitle: 'All customers ranked by lifetime purchases',
    columns: [
      { key: 'name', label: 'Customer' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' },
      { key: 'orders', label: 'Orders', type: 'number' }, { key: 'total', label: 'Total purchases', type: 'money' },
      { key: 'due', label: 'Balance due', type: 'money' }, { key: 'last', label: 'Last purchase', type: 'date' },
    ],
    rows: list.map((c) => ({ name: c.name, phone: c.phone, email: c.email || '', orders: c.totalOrders, total: c.totalPurchaseAmount, due: c.dueBalance, last: c.lastPurchaseAt })),
    summary: { Customers: list.length, 'Lifetime sales': money(list.reduce((s, c) => s + c.totalPurchaseAmount, 0)), 'Outstanding dues': money(list.reduce((s, c) => s + c.dueBalance, 0)) },
  };
}

async function suppliersReport() {
  const list = await Supplier.find({ isDeleted: false }).sort({ name: 1 }).lean();
  return {
    title: 'Supplier Report', subtitle: 'Purchases and outstanding balances',
    columns: [
      { key: 'name', label: 'Supplier' }, { key: 'contact', label: 'Contact' }, { key: 'phone', label: 'Phone' },
      { key: 'purchased', label: 'Total purchased', type: 'money' }, { key: 'outstanding', label: 'We owe', type: 'money' },
    ],
    rows: list.map((s) => ({ name: s.name, contact: s.contactPerson || '', phone: s.phone, purchased: s.totalPurchased, outstanding: s.outstandingBalance })),
    summary: { Suppliers: list.length, 'Total purchased': money(list.reduce((s, x) => s + x.totalPurchased, 0)), 'Total outstanding': money(list.reduce((s, x) => s + x.outstandingBalance, 0)) },
  };
}

async function expensesReport({ start, end }) {
  const list = await Expense.find({ date: { $gte: start, $lte: end } }).sort({ date: -1 }).lean();
  const byCat = {};
  list.forEach((e) => { byCat[e.category] = round2((byCat[e.category] || 0) + e.amount); });
  return {
    title: 'Expense Report', subtitle: `${iso(start)} to ${iso(end)}`,
    columns: [
      { key: 'date', label: 'Date', type: 'date' }, { key: 'title', label: 'Title' }, { key: 'category', label: 'Category' },
      { key: 'method', label: 'Method' }, { key: 'amount', label: 'Amount', type: 'money' },
    ],
    rows: list.map((e) => ({ date: e.date, title: e.title, category: e.category, method: e.paymentMethod, amount: e.amount })),
    summary: { Total: money(list.reduce((s, e) => s + e.amount, 0)), ...Object.fromEntries(Object.entries(byCat).map(([k, v]) => [k, money(v)])) },
  };
}

async function getReport(type, query = {}) {
  if (!REPORT_TYPES.includes(type)) throw ApiError.notFound(`Unknown report "${type}". Available: ${REPORT_TYPES.join(', ')}`);
  const settings = await PharmacySetting.get();
  const tz = settings.timezone;
  const range = await defaultRange(type, query, tz);
  if (type.startsWith('sales-')) return salesReport(type, range, tz);
  switch (type) {
    case 'purchases': return purchasesReport(range);
    case 'inventory': return inventoryReport();
    case 'expiry': return expiryReport(settings, query);
    case 'profit-loss': return profitLossReport(range);
    case 'customers': return customersReport();
    case 'suppliers': return suppliersReport();
    default: return expensesReport(range);
  }
}

module.exports = { getReport, REPORT_TYPES };
