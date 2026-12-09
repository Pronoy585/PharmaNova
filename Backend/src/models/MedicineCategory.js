const mongoose = require('mongoose');

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    slug: { type: String, required: true, trim: true, lowercase: true },
    description: { type: String, trim: true, maxlength: 300 },
    icon: { type: String, default: 'pill' },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// Unique among non-deleted categories only
categorySchema.index({ slug: 1 }, { unique: true, partialFilterExpression: { isDeleted: false } });

categorySchema.statics.slugify = (name) =>
  String(name).toLowerCase().trim().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

module.exports = mongoose.model('MedicineCategory', categorySchema);
