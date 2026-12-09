const mongoose = require('mongoose');

const saleSchema = new mongoose.Schema(
  {
    invoiceNumber: { type: String, required: true, unique: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', index: true },
    items: [{ type: mongoose.Schema.Types.ObjectId, ref: 'SaleItem' }],
    subtotal: { type: Number, required: true, min: 0 },
    discountType: { type: String, enum: ['none', 'percent', 'fixed'], default: 'none' },
    discountValue: { type: Number, default: 0, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    taxRate: { type: Number, default: 0, min: 0 },
    taxAmount: { type: Number, default: 0, min: 0 },
    grandTotal: { type: Number, required: true, min: 0 },
    amountPaid: { type: Number, default: 0, min: 0 },
    changeGiven: { type: Number, default: 0, min: 0 },
    costOfGoods: { type: Number, default: 0, min: 0 }, // actual batch cost, for profit reports
    paymentStatus: { type: String, enum: ['unpaid', 'partial', 'paid', 'refunded'], default: 'unpaid' },
    status: { type: String, enum: ['pending', 'completed', 'cancelled', 'refunded'], default: 'completed', index: true },
    prescriptionVerified: { type: Boolean, default: false },
    notes: { type: String, trim: true, maxlength: 500 },
    idempotencyKey: { type: String },
    cashier: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    completedAt: { type: Date },
    cancelledAt: { type: Date },
    refundedAt: { type: Date },
    cancelReason: { type: String, trim: true, maxlength: 300 },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

saleSchema.index({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
saleSchema.index({ createdAt: -1 });
saleSchema.index({ status: 1, completedAt: -1 });
saleSchema.index({ customer: 1, createdAt: -1 });

module.exports = mongoose.model('Sale', saleSchema);
