const mongoose = require('mongoose');

const allocationSchema = new mongoose.Schema(
  {
    batch: { type: mongoose.Schema.Types.ObjectId, ref: 'MedicineBatch', required: true },
    batchNumber: String,
    quantity: { type: Number, required: true, min: 1 },
    costPrice: { type: Number, required: true, min: 0 },
    expiryDate: Date,
  },
  { _id: false }
);

const saleItemSchema = new mongoose.Schema(
  {
    sale: { type: mongoose.Schema.Types.ObjectId, ref: 'Sale', required: true, index: true },
    medicine: { type: mongoose.Schema.Types.ObjectId, ref: 'Medicine', required: true, index: true },
    medicineName: { type: String, required: true }, // snapshot
    sku: String,
    quantity: { type: Number, required: true, min: [1, 'Quantity must be at least 1'], validate: Number.isInteger },
    unitPrice: { type: Number, required: true, min: 0 }, // taken from the DB, never from the client
    costPrice: { type: Number, default: 0, min: 0 }, // weighted batch cost per unit
    lineTotal: { type: Number, required: true, min: 0 },
    allocations: { type: [allocationSchema], default: [] }, // FEFO batch breakdown
  },
  { timestamps: true }
);

module.exports = mongoose.model('SaleItem', saleItemSchema);
