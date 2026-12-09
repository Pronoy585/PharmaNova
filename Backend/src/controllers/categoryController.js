const MedicineCategory = require('../models/MedicineCategory');
const Medicine = require('../models/Medicine');
const ApiError = require('../utils/ApiError');
const { asyncHandler, ok, created, round2 } = require('../utils/helpers');
const { logActivity } = require('../utils/activity');

exports.list = asyncHandler(async (_req, res) => {
  const [cats, stats] = await Promise.all([
    MedicineCategory.find({ isDeleted: false }).sort({ name: 1 }).lean(),
    Medicine.aggregate([
      { $match: { isDeleted: false } },
      {
        $group: {
          _id: '$category', products: { $sum: 1 }, units: { $sum: '$stockQuantity' },
          stockValue: { $sum: { $multiply: ['$stockQuantity', '$purchasePrice'] } },
          retailValue: { $sum: { $multiply: ['$stockQuantity', '$sellingPrice'] } },
          lowStock: { $sum: { $cond: [{ $and: [{ $gt: ['$stockQuantity', 0] }, { $lte: ['$stockQuantity', '$minStockLevel'] }] }, 1, 0] } },
          outOfStock: { $sum: { $cond: [{ $eq: ['$stockQuantity', 0] }, 1, 0] } },
        },
      },
    ]),
  ]);
  const map = new Map(stats.map((s) => [String(s._id), s]));
  return ok(res, cats.map((c) => {
    const s = map.get(String(c._id)) || {};
    return {
      ...c, products: s.products || 0, units: s.units || 0, stockValue: round2(s.stockValue || 0),
      retailValue: round2(s.retailValue || 0), lowStock: s.lowStock || 0, outOfStock: s.outOfStock || 0,
    };
  }));
});

exports.create = asyncHandler(async (req, res) => {
  const slug = MedicineCategory.slugify(req.body.name);
  if (await MedicineCategory.exists({ slug, isDeleted: false })) throw ApiError.conflict('A category with this name already exists');
  const cat = await MedicineCategory.create({ ...req.body, slug });
  await logActivity(req, { action: 'create', entity: 'MedicineCategory', entityId: cat._id, description: `Created category ${cat.name}` });
  return created(res, cat, 'Category created');
});

exports.update = asyncHandler(async (req, res) => {
  const cat = await MedicineCategory.findOne({ _id: req.params.id, isDeleted: false });
  if (!cat) throw ApiError.notFound('Category not found');
  const slug = MedicineCategory.slugify(req.body.name);
  if (await MedicineCategory.exists({ slug, isDeleted: false, _id: { $ne: cat._id } })) throw ApiError.conflict('A category with this name already exists');
  Object.assign(cat, req.body, { slug });
  await cat.save();
  await logActivity(req, { action: 'update', entity: 'MedicineCategory', entityId: cat._id, description: `Updated category ${cat.name}` });
  return ok(res, cat, 'Category updated');
});

exports.remove = asyncHandler(async (req, res) => {
  const cat = await MedicineCategory.findOne({ _id: req.params.id, isDeleted: false });
  if (!cat) throw ApiError.notFound('Category not found');
  const used = await Medicine.countDocuments({ category: cat._id, isDeleted: false });
  if (used > 0) throw ApiError.conflict(`Cannot delete: ${used} medicine(s) still use this category. Move or delete them first.`);
  cat.isDeleted = true;
  await cat.save();
  await logActivity(req, { action: 'delete', entity: 'MedicineCategory', entityId: cat._id, description: `Deleted category ${cat.name}` });
  return ok(res, null, 'Category deleted');
});
