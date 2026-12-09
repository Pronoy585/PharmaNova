const mongoose = require('mongoose');

const settingSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main', unique: true }, // singleton document
    pharmacyName: { type: String, default: 'PharmaNova Pharmacy', trim: true },
    logo: { type: String },
    address: { type: String, default: '', trim: true },
    phone: { type: String, default: '', trim: true },
    email: { type: String, default: '', trim: true, lowercase: true },
    currency: { type: String, default: 'BDT' },
    currencySymbol: { type: String, default: '৳' },
    timezone: { type: String, default: 'Asia/Dhaka' },
    dateFormat: { type: String, enum: ['DD-MM-YYYY', 'MM-DD-YYYY', 'YYYY-MM-DD'], default: 'DD-MM-YYYY' },
    invoice: {
      prefix: { type: String, default: 'INV', trim: true, uppercase: true, maxlength: 8 },
      footerNote: { type: String, default: 'Thank you for choosing us. Get well soon!', maxlength: 300 },
      showLogo: { type: Boolean, default: true },
    },
    tax: {
      enabled: { type: Boolean, default: false },
      name: { type: String, default: 'VAT' },
      rate: { type: Number, default: 0, min: 0, max: 100 },
    },
    stockAlertThreshold: { type: Number, default: 10, min: 0 }, // default min level for new medicines
    expiryAlertDays: { type: Number, default: 90, min: 1 },
    maxDiscountPercent: { type: Number, default: 20, min: 0, max: 100 }, // cap for staff without unlimited_discount
  },
  { timestamps: true }
);

settingSchema.statics.get = async function get() {
  let doc = await this.findOne({ key: 'main' });
  if (!doc) doc = await this.create({ key: 'main' });
  return doc;
};

module.exports = mongoose.model('PharmacySetting', settingSchema);
