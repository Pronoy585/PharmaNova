const mongoose = require('mongoose');

const EXPENSE_CATEGORIES = [
  'Rent', 'Utilities', 'Salaries', 'Transport', 'Maintenance', 'Marketing',
  'Licenses & Fees', 'Supplies', 'Insurance', 'Miscellaneous',
];

const expenseSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 150 },
    category: { type: String, required: true, enum: EXPENSE_CATEGORIES },
    amount: { type: Number, required: true, min: [0.01, 'Amount must be greater than zero'] },
    date: { type: Date, required: true, default: Date.now },
    description: { type: String, trim: true, maxlength: 500 },
    paymentMethod: { type: String, enum: ['cash', 'card', 'mfs', 'bank'], default: 'cash' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

expenseSchema.index({ date: -1 });
expenseSchema.index({ category: 1, date: -1 });

expenseSchema.statics.CATEGORIES = EXPENSE_CATEGORIES;

module.exports = mongoose.model('Expense', expenseSchema);
