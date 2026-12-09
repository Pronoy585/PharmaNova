const mongoose = require('mongoose');

const customerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    phone: { type: String, required: true, trim: true, maxlength: 30 },
    email: { type: String, trim: true, lowercase: true },
    address: { type: String, trim: true, maxlength: 300 },
    dateOfBirth: { type: Date },
    notes: { type: String, trim: true, maxlength: 1000 },
    totalPurchaseAmount: { type: Number, default: 0 },
    totalOrders: { type: Number, default: 0 },
    dueBalance: { type: Number, default: 0 }, // unpaid amount owed by the customer
    lastPurchaseAt: { type: Date },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

customerSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { isDeleted: false } });
customerSchema.index({ name: 'text', phone: 'text', email: 'text' });
customerSchema.index({ isDeleted: 1, createdAt: -1 });

module.exports = mongoose.model('Customer', customerSchema);
