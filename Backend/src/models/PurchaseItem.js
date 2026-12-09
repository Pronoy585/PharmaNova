const mongoose = require('mongoose');

const purchaseItemSchema = new mongoose.Schema(
  {
    purchase: { type: mongoose.Schema.Types.ObjectId, ref: 'Purchase', required: true, index: true },
    medicine: { type: mongoose.Schema.Types.ObjectId, ref: 'Medicine', required: true, index: true },
    medicineName: { type: String }, // snapshot for invoices
    batchNumber: { type: String, required: true, trim: true, uppercase: true },
    quantity: { type: Number, required: true, min: [1, 'Quantity must be at least 1'], validate: Number.isInteger },
    purchasePrice: { type: Number, required: true, min: [0, 'Price cannot be negative'] },
    manufacturingDate: { type: Date },
    expiryDate: { type: Date, required: true },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PurchaseItem', purchaseItemSchema);
