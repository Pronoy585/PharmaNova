const mongoose = require('mongoose');

const TYPES = [
  'opening', 'purchase', 'stock_in', 'stock_out', 'sale', 'sale_return',
  'adjustment', 'transfer_out', 'transfer_in', 'expired_disposal', 'damaged',
];

const inventoryTransactionSchema = new mongoose.Schema(
  {
    medicine: { type: mongoose.Schema.Types.ObjectId, ref: 'Medicine', required: true },
    batch: { type: mongoose.Schema.Types.ObjectId, ref: 'MedicineBatch' },
    batchNumber: String,
    type: { type: String, enum: TYPES, required: true },
    quantity: { type: Number, required: true }, // signed: + adds stock, - removes
    balanceAfter: { type: Number }, // medicine-level sellable stock after the movement
    unitCost: { type: Number, default: 0 },
    reason: { type: String, trim: true, maxlength: 300 },
    reference: { type: String, trim: true }, // invoice / PO number
    refModel: { type: String, enum: ['Sale', 'Purchase', null] },
    refId: { type: mongoose.Schema.Types.ObjectId },
    fromLocation: String,
    toLocation: String,
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

inventoryTransactionSchema.index({ medicine: 1, createdAt: -1 });
inventoryTransactionSchema.index({ type: 1, createdAt: -1 });
inventoryTransactionSchema.index({ createdAt: -1 });

inventoryTransactionSchema.statics.TYPES = TYPES;

module.exports = mongoose.model('InventoryTransaction', inventoryTransactionSchema);
