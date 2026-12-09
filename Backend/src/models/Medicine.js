const mongoose = require('mongoose');

const DOSAGE_FORMS = [
  'Tablet', 'Capsule', 'Syrup', 'Suspension', 'Injection', 'Cream', 'Ointment', 'Gel',
  'Drops', 'Inhaler', 'Powder', 'Lotion', 'Spray', 'Suppository', 'Patch', 'Other',
];

const medicineSchema = new mongoose.Schema(
  {
    medicineId: { type: String, required: true, unique: true }, // MED-000001
    name: { type: String, required: true, trim: true, maxlength: 150 },
    genericName: { type: String, trim: true, maxlength: 150 },
    brandName: { type: String, trim: true, maxlength: 150 },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'MedicineCategory', required: true, index: true },
    manufacturer: { type: String, trim: true, maxlength: 150, index: true },
    description: { type: String, trim: true, maxlength: 2000 },
    dosageForm: { type: String, enum: DOSAGE_FORMS, default: 'Tablet' },
    strength: { type: String, trim: true, maxlength: 50 },
    barcode: { type: String, trim: true, maxlength: 64 },
    sku: { type: String, required: true, trim: true, uppercase: true, maxlength: 64 },
    purchasePrice: { type: Number, required: true, min: [0, 'Purchase price cannot be negative'] },
    sellingPrice: { type: Number, required: true, min: [0, 'Selling price cannot be negative'] },
    // Sellable (non-expired) units across all batches. Maintained by inventoryService.
    stockQuantity: { type: Number, default: 0, min: 0 },
    minStockLevel: { type: Number, default: 10, min: 0 },
    batchNumber: { type: String, trim: true }, // latest/primary batch (informational)
    manufacturingDate: { type: Date },
    expiryDate: { type: Date }, // earliest sellable expiry (informational, maintained from batches)
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier' },
    prescriptionRequired: { type: Boolean, default: false },
    image: { type: String },
    isDeleted: { type: Boolean, default: false, index: true },
    deletedAt: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

medicineSchema.index({ sku: 1 }, { unique: true, partialFilterExpression: { isDeleted: false } });
medicineSchema.index(
  { barcode: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false, barcode: { $type: 'string' } } }
);
medicineSchema.index({ name: 'text', genericName: 'text', brandName: 'text' });
medicineSchema.index({ name: 1 });
medicineSchema.index({ stockQuantity: 1 });
medicineSchema.index({ createdAt: -1 });

medicineSchema.pre('validate', function check() {
  if (this.sellingPrice != null && this.purchasePrice != null && this.sellingPrice < this.purchasePrice) {
    this.invalidate('sellingPrice', 'Selling price cannot be lower than purchase price');
  }
  if (this.manufacturingDate && this.expiryDate && this.expiryDate <= this.manufacturingDate) {
    this.invalidate('expiryDate', 'Expiry date must be after manufacturing date');
  }
});

medicineSchema.statics.DOSAGE_FORMS = DOSAGE_FORMS;

module.exports = mongoose.model('Medicine', medicineSchema);
