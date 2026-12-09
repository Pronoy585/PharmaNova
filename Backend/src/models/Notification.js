const mongoose = require('mongoose');

const TYPES = ['low_stock', 'out_of_stock', 'expiring_soon', 'expired', 'new_sale', 'new_purchase', 'system'];

const notificationSchema = new mongoose.Schema(
  {
    type: { type: String, enum: TYPES, required: true, index: true },
    severity: { type: String, enum: ['info', 'success', 'warning', 'danger'], default: 'info' },
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    link: { type: String }, // frontend route to open
    dedupeKey: { type: String }, // prevents repeating the same alert
    readBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], // per-user read state
  },
  { timestamps: true }
);

notificationSchema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });
notificationSchema.index({ createdAt: -1 });
// Auto-purge after 90 days
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 });

notificationSchema.statics.TYPES = TYPES;

module.exports = mongoose.model('Notification', notificationSchema);
