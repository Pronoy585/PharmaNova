const mongoose = require('mongoose');

const batchSchema = new mongoose.Schema(
  {
    medicine: { type: mongoose.Schema.Types.ObjectId, ref: 'Medicine', required: true },
    batchNumber: { type: String, required: true, trim: true, uppercase: true },
    location: { type: String, default: 'Main Store', trim: true }, // used by stock transfers
    quantity: { type: Number, required: true, min: [0, 'Batch quantity cannot be negative'], default: 0 },
    initialQuantity: { type: Number, default: 0, min: 0 },
    purchasePrice: { type: Number, required: true, min: 0 }, // unit cost of this batch
    manufacturingDate: { type: Date },
    expiryDate: { type: Date, required: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier' },
    purchase: { type: mongoose.Schema.Types.ObjectId, ref: 'Purchase' },
    status: { type: String, enum: ['active', 'quarantined', 'disposed'], default: 'active' },
  },
  { timestamps: true }
);

batchSchema.index({ medicine: 1, batchNumber: 1, location: 1 }, { unique: true });
// FEFO lookups
batchSchema.index({ medicine: 1, status: 1, expiryDate: 1 });
batchSchema.index({ expiryDate: 1 });

module.exports = mongoose.model('MedicineBatch', batchSchema);
