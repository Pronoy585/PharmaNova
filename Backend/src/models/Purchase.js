const mongoose = require('mongoose');

const purchaseSchema = new mongoose.Schema(
  {
    poNumber: { type: String, required: true, unique: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    items: [{ type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseItem' }],
    subtotal: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    taxAmount: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    amountPaid: { type: Number, default: 0, min: 0 },
    paymentStatus: { type: String, enum: ['unpaid', 'partial', 'paid'], default: 'unpaid' },
    status: { type: String, enum: ['draft', 'ordered', 'received', 'cancelled'], default: 'ordered', index: true },
    orderDate: { type: Date, default: Date.now },
    expectedDate: { type: Date },
    receivedAt: { type: Date },
    notes: { type: String, trim: true, maxlength: 1000 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

purchaseSchema.index({ createdAt: -1 });
purchaseSchema.index({ supplier: 1, createdAt: -1 });

module.exports = mongoose.model('Purchase', purchaseSchema);
