const mongoose = require('mongoose');

const supplierSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 150 },
    contactPerson: { type: String, trim: true, maxlength: 100 },
    phone: { type: String, required: true, trim: true, maxlength: 30 },
    email: { type: String, trim: true, lowercase: true },
    address: { type: String, trim: true, maxlength: 300 },
    city: { type: String, trim: true },
    notes: { type: String, trim: true, maxlength: 1000 },
    outstandingBalance: { type: Number, default: 0 }, // amount we owe the supplier
    totalPurchased: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

supplierSchema.index({ name: 'text', contactPerson: 'text', phone: 'text' });
supplierSchema.index({ isDeleted: 1, name: 1 });

module.exports = mongoose.model('Supplier', supplierSchema);
