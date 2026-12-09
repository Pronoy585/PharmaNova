const { parse } = require('csv-parse/sync');
const { Parser } = require('json2csv');
const Medicine = require('../models/Medicine');
const MedicineCategory = require('../models/MedicineCategory');
const MedicineBatch = require('../models/MedicineBatch');
const InventoryTransaction = require('../models/InventoryTransaction');
const SaleItem = require('../models/SaleItem');
const Counter = require('../models/Counter');
const PharmacySetting = require('../models/PharmacySetting');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created, parsePagination, parseSort, pageMeta, escapeRegex, withTransaction, sess } = require('../utils/helpers');
const { logActivity } = require('../utils/activity');
const { safeCell } = require('../utils/exporter');
const inventory = require('../services/inventoryService');
const validators = require('../validators');

const POPULATE = [{ path: 'category', select: 'name' }, { path: 'supplier', select: 'name' }];

async function stockFilter(status, settings) {
  const now = new Date();
  switch (status) {
    case 'in': return { $expr: { $gt: ['$stockQuantity', '$minStockLevel'] } };
    case 'low': return { stockQuantity: { $gt: 0 }, $expr: { $lte: ['$stockQuantity', '$minStockLevel'] } };
    case 'out': return { stockQuantity: 0 };
    case 'expiring': {
      const ids = await MedicineBatch.find({ status: 'active', quantity: { $gt: 0 }, expiryDate: { $gt: now, $lte: new Date(now.getTime() + settings.expiryAlertDays * 86400000) } }).distinct('medicine');
      return { _id: { $in: ids } };
    }
    case 'expired': {
      const ids = await MedicineBatch.find({ status: 'active', quantity: { $gt: 0 }, expiryDate: { $lte: now } }).distinct('medicine');
      return { _id: { $in: ids } };
    }
    default: return {};
  }
}

async function buildFilter(q) {
  const settings = await PharmacySetting.get();
  const filter = { isDeleted: false };
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ name: rx }, { genericName: rx }, { brandName: rx }, { sku: rx }, { barcode: rx }, { medicineId: rx }];
  }
  if (q.barcode) filter.barcode = String(q.barcode);
  if (q.category) filter.category = q.category;
  if (q.manufacturer) filter.manufacturer = new RegExp(`^${escapeRegex(q.manufacturer)}$`, 'i');
  if (q.prescription !== undefined) filter.prescriptionRequired = q.prescription;
  if (q.stock) Object.assign(filter, await stockFilter(q.stock, settings));
  return filter;
}

/** Shared by the create endpoint and CSV import. */
async function createMedicine(data, user) {
  const { categoryId, supplierId, stockQuantity, batchNumber, manufacturingDate, expiryDate, ...rest } = data;
  const category = await MedicineCategory.findOne({ _id: categoryId, isDeleted: false });
  if (!category) throw ApiError.unprocessable('Category not found');
  if (await Medicine.exists({ sku: rest.sku, isDeleted: false })) throw ApiError.conflict(`SKU "${rest.sku}" is already in use`);
  if (rest.barcode && (await Medicine.exists({ barcode: rest.barcode, isDeleted: false }))) throw ApiError.conflict(`Barcode "${rest.barcode}" is already in use`);

  const id = await withTransaction(async (session) => {
    const seq = await Counter.next('medicine', session);
    const [med] = await Medicine.create([{
      ...rest, category: category._id, supplier: supplierId, medicineId: `MED-${String(seq).padStart(6, '0')}`,
      createdBy: user._id, stockQuantity: 0, batchNumber, manufacturingDate, expiryDate,
    }], sess(session));
    if (stockQuantity > 0) {
      await inventory.addStock({
        medicineId: med._id, batchNumber, quantity: stockQuantity, purchasePrice: rest.purchasePrice, manufacturingDate,
        expiryDate, supplier: supplierId, type: 'opening', reason: 'Opening stock', user, session,
      });
    }
    return med._id;
  });
  return Medicine.findById(id).populate(POPULATE);
}

exports.list = asyncHandler(async (req, res) => {
  const q = req.validatedQuery || req.query;
  const { page, limit, skip } = parsePagination(q);
  const filter = await buildFilter(q);
  const sort = parseSort(q.sort, ['name', 'sellingPrice', 'purchasePrice', 'stockQuantity', 'expiryDate', 'createdAt', 'medicineId'], { createdAt: -1 });
  const [items, total] = await Promise.all([
    Medicine.find(filter).populate(POPULATE).sort(sort).skip(skip).limit(limit),
    Medicine.countDocuments(filter),
  ]);
  return ok(res, items, 'OK', 200, pageMeta(page, limit, total));
});

exports.manufacturers = asyncHandler(async (_req, res) => {
  const list = await Medicine.distinct('manufacturer', { isDeleted: false, manufacturer: { $nin: [null, ''] } });
  return ok(res, list.sort((a, b) => a.localeCompare(b)));
});

exports.summary = asyncHandler(async (_req, res) => {
  const base = { isDeleted: false };
  const [total, low, out] = await Promise.all([
    Medicine.countDocuments(base),
    Medicine.countDocuments({ ...base, stockQuantity: { $gt: 0 }, $expr: { $lte: ['$stockQuantity', '$minStockLevel'] } }),
    Medicine.countDocuments({ ...base, stockQuantity: 0 }),
  ]);
  return ok(res, { total, lowStock: low, outOfStock: out });
});

exports.get = asyncHandler(async (req, res) => {
  const med = await Medicine.findOne({ _id: req.params.id, isDeleted: false }).populate(POPULATE);
  if (!med) throw ApiError.notFound('Medicine not found');
  const batches = await MedicineBatch.find({ medicine: med._id, quantity: { $gt: 0 } }).sort({ expiryDate: 1 });
  return ok(res, { ...med.toObject(), batches });
});

exports.create = asyncHandler(async (req, res) => {
  const med = await createMedicine(req.body, req.user);
  await logActivity(req, { action: 'create', entity: 'Medicine', entityId: med._id, description: `Created medicine ${med.name} (${med.medicineId})` });
  return created(res, med, 'Medicine created');
});

exports.update = asyncHandler(async (req, res) => {
  const med = await Medicine.findOne({ _id: req.params.id, isDeleted: false });
  if (!med) throw ApiError.notFound('Medicine not found');
  const { categoryId, supplierId, ...rest } = req.body;

  if (rest.sku && rest.sku !== med.sku && (await Medicine.exists({ sku: rest.sku, isDeleted: false, _id: { $ne: med._id } }))) throw ApiError.conflict(`SKU "${rest.sku}" is already in use`);
  if (rest.barcode && rest.barcode !== med.barcode && (await Medicine.exists({ barcode: rest.barcode, isDeleted: false, _id: { $ne: med._id } }))) throw ApiError.conflict(`Barcode "${rest.barcode}" is already in use`);
  if (categoryId) {
    if (!(await MedicineCategory.exists({ _id: categoryId, isDeleted: false }))) throw ApiError.unprocessable('Category not found');
    med.category = categoryId;
  }
  if (supplierId !== undefined) med.supplier = supplierId;
  Object.assign(med, rest);
  if (rest.barcode === undefined && 'barcode' in req.body) med.barcode = undefined;
  await med.save();
  await med.populate(POPULATE);
  await logActivity(req, { action: 'update', entity: 'Medicine', entityId: med._id, description: `Updated medicine ${med.name}`, meta: { fields: Object.keys(req.body) } });
  return ok(res, med, 'Medicine updated');
});

/** Soft delete keeps sales and inventory history intact and frees the SKU/barcode for reuse. */
exports.remove = asyncHandler(async (req, res) => {
  const med = await Medicine.findOne({ _id: req.params.id, isDeleted: false });
  if (!med) throw ApiError.notFound('Medicine not found');
  med.isDeleted = true;
  med.deletedAt = new Date();
  await med.save();
  await logActivity(req, { action: 'delete', entity: 'Medicine', entityId: med._id, description: `Deleted medicine ${med.name} (${med.medicineId})` });
  const history = (await SaleItem.exists({ medicine: med._id })) || (await InventoryTransaction.exists({ medicine: med._id }));
  return ok(res, { archived: !!history }, 'Medicine deleted');
});

const CSV_COLUMNS = [
  'medicineId', 'name', 'genericName', 'brandName', 'category', 'manufacturer', 'dosageForm', 'strength', 'barcode', 'sku',
  'purchasePrice', 'sellingPrice', 'stockQuantity', 'minStockLevel', 'prescriptionRequired', 'description',
];

exports.exportCsv = asyncHandler(async (req, res) => {
  const filter = await buildFilter(req.validatedQuery || req.query);
  const meds = await Medicine.find(filter).populate('category', 'name').sort({ name: 1 }).lean();
  const rows = meds.map((m) => ({ ...m, category: m.category ? m.category.name : '' }));
  const parser = new Parser({ fields: CSV_COLUMNS.map((k) => ({ label: k, value: (r) => safeCell(r[k] ?? '') })), withBOM: true });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="medicines-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(parser.parse(rows));
});

exports.importTemplate = asyncHandler(async (_req, res) => {
  const sample = 'name,genericName,brandName,category,manufacturer,dosageForm,strength,barcode,sku,purchasePrice,sellingPrice,stockQuantity,minStockLevel,batchNumber,expiryDate,prescriptionRequired,description\n'
    + 'Paracetamol,Paracetamol,Napa,Pain Relievers,Beximco,Tablet,500mg,8901234567890,PARA-500,1.20,2.00,100,20,B2026-01,2028-12-31,false,Pain and fever relief\n';
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="medicine-import-template.csv"');
  res.send(sample);
});

exports.importCsv = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('No CSV file uploaded (field name: file)');
  let records;
  try {
    records = parse(req.file.buffer.toString('utf8'), { columns: (h) => h.map((x) => x.trim()), skip_empty_lines: true, trim: true, bom: true });
  } catch (err) {
    throw ApiError.badRequest(`Could not read the CSV: ${err.message}`);
  }
  if (records.length === 0) throw ApiError.badRequest('The CSV file has no rows');
  if (records.length > 1000) throw ApiError.badRequest('A maximum of 1000 rows can be imported at once');

  const cats = await MedicineCategory.find({ isDeleted: false }).lean();
  const catByName = new Map(cats.map((c) => [c.name.toLowerCase(), c._id]));
  const settings = await PharmacySetting.get();

  const results = { total: records.length, created: 0, failed: [] };
  for (let i = 0; i < records.length; i += 1) {
    const row = records[i];
    const line = i + 2; // header is line 1
    try {
      const catId = catByName.get(String(row.category || '').toLowerCase());
      if (!catId) throw new Error(`Unknown category "${row.category || ''}"`);
      const parsed = validators.medicineCreate.safeParse({
        ...row, categoryId: String(catId), minStockLevel: row.minStockLevel || settings.stockAlertThreshold,
        stockQuantity: row.stockQuantity || 0, dosageForm: row.dosageForm || 'Tablet', prescriptionRequired: row.prescriptionRequired || false,
      });
      if (!parsed.success) throw new Error(parsed.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '));
      await createMedicine(parsed.data, req.user);
      results.created += 1;
    } catch (err) {
      results.failed.push({ line, name: row.name || '', error: err.message });
    }
  }
  await logActivity(req, { action: 'import', entity: 'Medicine', description: `Imported medicines: ${results.created} created, ${results.failed.length} failed` });
  return ok(res, results, `Import finished: ${results.created} created, ${results.failed.length} failed`);
});
