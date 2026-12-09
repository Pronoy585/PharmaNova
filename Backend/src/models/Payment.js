const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['sale', 'refund', 'purchase', 'supplier_payment'], required: true, index: true },
    sale: { type: mongoose.Schema.Types.ObjectId, ref: 'Sale', index: true },
    purchase: { type: mongoose.Schema.Types.ObjectId, ref: 'Purchase', index: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier' },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
    method: { type: String, enum: ['cash', 'card', 'mfs'], required: true },
    provider: { type: String, trim: true }, // bKash, Nagad, Rocket, Visa...
    reference: { type: String, trim: true }, // MFS transaction ID / card auth code
    amount: { type: Number, required: true, min: [0.01, 'Amount must be greater than zero'] },
    status: { type: String, enum: ['completed', 'pending', 'failed'], default: 'completed' },
    paidAt: { type: Date, default: Date.now },
    note: { type: String, trim: true, maxlength: 300 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

paymentSchema.index({ paidAt: -1 });
paymentSchema.index({ method: 1, paidAt: -1 });
// An MFS transaction ID may only be used once per provider
paymentSchema.index(
  { provider: 1, reference: 1 },
  { unique: true, partialFilterExpression: { method: 'mfs', type: { $in: ['sale', 'purchase', 'supplier_payment'] }, reference: { $type: 'string' } } }
);

module.exports = mongoose.model('Payment', paymentSchema);
