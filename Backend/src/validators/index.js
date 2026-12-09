const { z } = require('zod');

// Friendlier default messages for form-style errors
z.config({
  customError: (iss) => {
    if (iss.code === 'invalid_type') {
      if (iss.input === undefined || iss.input === null) return 'Required';
      if (iss.expected === 'number' || iss.expected === 'int') return 'Must be a number';
    }
    return undefined;
  },
});

const blankToUndef = (v) => (v === '' || v === null ? undefined : v);
const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const optId = z.preprocess(blankToUndef, objectId.optional());
const optStr = (max = 300) => z.preprocess(blankToUndef, z.string().trim().max(max).optional());
const reqStr = (max = 150, min = 1) => z.string({ required_error: 'Required' }).trim().min(min, 'Required').max(max);
const optDate = z.preprocess(blankToUndef, z.coerce.date().optional());
const reqDate = z.coerce.date({ required_error: 'Required', invalid_type_error: 'Invalid date' });
const money = z.coerce.number({ invalid_type_error: 'Must be a number' }).min(0, 'Cannot be negative').max(100000000);
const posMoney = z.coerce.number({ invalid_type_error: 'Must be a number' }).gt(0, 'Must be greater than zero').max(100000000);
const qty = z.coerce.number().int('Must be a whole number').min(1, 'Must be at least 1').max(1000000);
const email = z.preprocess(blankToUndef, z.string().trim().toLowerCase().email('Invalid email').optional());
const phone = z.string().trim().min(6, 'Invalid phone number').max(30).regex(/^[0-9+\-()\s]+$/, 'Invalid phone number');
const bool = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());
const password = z.string().min(8, 'Password must be at least 8 characters').max(100)
  .regex(/[a-z]/, 'Include a lowercase letter').regex(/[A-Z]/, 'Include an uppercase letter').regex(/[0-9]/, 'Include a number');

const idParam = z.object({ id: objectId });

const listQuery = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  search: z.string().trim().max(100).optional(),
  sort: z.string().max(40).optional(),
}).passthrough();

/* ------------------------------- auth ------------------------------- */
const register = z.object({
  name: reqStr(80, 2), email: z.string().trim().toLowerCase().email('Invalid email'), password,
  phone: z.preprocess(blankToUndef, phone.optional()),
});
const login = z.object({ email: z.string().trim().toLowerCase().email('Invalid email'), password: z.string().min(1, 'Password is required') });
const forgot = z.object({ email: z.string().trim().toLowerCase().email('Invalid email') });
const reset = z.object({ token: z.string().min(20), password });
const changePassword = z.object({ currentPassword: z.string().min(1, 'Required'), newPassword: password });
const updateProfile = z.object({ name: reqStr(80, 2).optional(), phone: z.preprocess(blankToUndef, phone.optional()), avatar: optStr(300) });

/* ------------------------------- users ------------------------------ */
const createUser = z.object({
  name: reqStr(80, 2), email: z.string().trim().toLowerCase().email(), password, roleId: objectId,
  phone: z.preprocess(blankToUndef, phone.optional()), isActive: bool.optional(),
});
const updateUser = z.object({
  name: reqStr(80, 2).optional(), email: z.string().trim().toLowerCase().email().optional(), roleId: objectId.optional(),
  phone: z.preprocess(blankToUndef, phone.optional()), isActive: bool.optional(), password: password.optional(),
});
const updateRole = z.object({ permissions: z.array(z.string().max(60)).max(100), description: optStr(300) });

/* ----------------------------- categories --------------------------- */
const category = z.object({ name: reqStr(80, 2), description: optStr(300), icon: optStr(30) });

/* ----------------------------- medicines ---------------------------- */
const medicineFields = {
  name: reqStr(150), genericName: optStr(150), brandName: optStr(150), categoryId: objectId, manufacturer: optStr(150),
  description: optStr(2000),
  dosageForm: z.enum(['Tablet', 'Capsule', 'Syrup', 'Suspension', 'Injection', 'Cream', 'Ointment', 'Gel', 'Drops', 'Inhaler', 'Powder', 'Lotion', 'Spray', 'Suppository', 'Patch', 'Other']).default('Tablet'),
  strength: optStr(50), barcode: z.preprocess(blankToUndef, z.string().trim().max(64).optional()),
  sku: reqStr(64).transform((s) => s.toUpperCase()),
  purchasePrice: money, sellingPrice: money, minStockLevel: z.coerce.number().int().min(0).max(1000000).default(10),
  supplierId: optId, prescriptionRequired: bool.default(false), image: optStr(300),
};
const medicineCreate = z.object({
  ...medicineFields,
  // optional opening stock (creates the first batch + an inventory record)
  stockQuantity: z.coerce.number().int().min(0).max(1000000).default(0),
  batchNumber: optStr(60), manufacturingDate: optDate, expiryDate: optDate,
}).superRefine((v, ctx) => {
  if (v.sellingPrice < v.purchasePrice) ctx.addIssue({ code: 'custom', path: ['sellingPrice'], message: 'Selling price cannot be lower than purchase price' });
  if (v.stockQuantity > 0) {
    if (!v.batchNumber) ctx.addIssue({ code: 'custom', path: ['batchNumber'], message: 'Batch number is required with opening stock' });
    if (!v.expiryDate) ctx.addIssue({ code: 'custom', path: ['expiryDate'], message: 'Expiry date is required with opening stock' });
    else if (v.expiryDate <= new Date()) ctx.addIssue({ code: 'custom', path: ['expiryDate'], message: 'Expiry date must be in the future' });
  }
  if (v.manufacturingDate && v.expiryDate && v.expiryDate <= v.manufacturingDate) {
    ctx.addIssue({ code: 'custom', path: ['expiryDate'], message: 'Expiry must be after manufacturing date' });
  }
});
const medicineUpdate = z.object(medicineFields).partial().superRefine((v, ctx) => {
  if (v.sellingPrice != null && v.purchasePrice != null && v.sellingPrice < v.purchasePrice) {
    ctx.addIssue({ code: 'custom', path: ['sellingPrice'], message: 'Selling price cannot be lower than purchase price' });
  }
});
const medicineList = listQuery.extend({
  category: optId, manufacturer: z.string().max(150).optional(),
  stock: z.enum(['in', 'low', 'out', 'expiring', 'expired']).optional(), prescription: bool.optional(),
});

/* ----------------------------- inventory ---------------------------- */
const stockIn = z.object({
  medicineId: objectId, batchNumber: reqStr(60), quantity: qty, purchasePrice: money.optional(),
  manufacturingDate: optDate, expiryDate: reqDate, supplierId: optId, location: optStr(60), reason: optStr(300),
});
const stockOut = z.object({
  batchId: objectId, quantity: qty, reason: reqStr(300, 3),
  type: z.enum(['stock_out', 'damaged', 'expired_disposal']).default('stock_out'),
});
const stockAdjust = z.object({
  batchId: objectId, newQuantity: z.coerce.number().int().min(0).max(1000000), reason: reqStr(300, 3),
});
const stockTransfer = z.object({ batchId: objectId, quantity: qty, toLocation: reqStr(60), reason: optStr(300) });

/* ----------------------- customers / suppliers ---------------------- */
const customer = z.object({
  name: reqStr(100, 2), phone, email, address: optStr(300), dateOfBirth: optDate, notes: optStr(1000),
});
const supplier = z.object({
  name: reqStr(150, 2), contactPerson: optStr(100), phone, email, address: optStr(300), city: optStr(80), notes: optStr(1000),
  isActive: bool.optional(),
});

/* --------------------------- purchases ------------------------------ */
const paymentInput = z.object({
  method: z.enum(['cash', 'card', 'mfs']), amount: posMoney, provider: optStr(40), reference: optStr(80), note: optStr(300),
});
const purchaseItem = z.object({
  medicineId: objectId, batchNumber: reqStr(60), quantity: qty, purchasePrice: money,
  manufacturingDate: optDate, expiryDate: reqDate,
});
const purchaseCreate = z.object({
  supplierId: objectId, items: z.array(purchaseItem).min(1, 'Add at least one medicine').max(100),
  discountAmount: money.default(0), taxAmount: money.default(0), expectedDate: optDate, notes: optStr(1000),
  status: z.enum(['draft', 'ordered']).default('ordered'), payment: paymentInput.optional(),
});
const purchaseUpdate = z.object({
  supplierId: optId, items: z.array(purchaseItem).min(1).max(100).optional(),
  discountAmount: money.optional(), taxAmount: money.optional(), expectedDate: optDate, notes: optStr(1000),
  status: z.enum(['draft', 'ordered']).optional(),
});
const cancelBody = z.object({ reason: z.preprocess(blankToUndef, z.string().trim().min(3, 'Please give a reason').max(300).optional()) });

/* ------------------------------ sales -------------------------------- */
const saleBody = z.object({
  items: z.array(z.object({ medicineId: objectId, quantity: qty })).min(1, 'Cart is empty').max(100),
  customerId: optId,
  discount: z.object({ type: z.enum(['none', 'percent', 'fixed']).default('none'), value: z.coerce.number().min(0).default(0) }).optional(),
  payments: z.array(paymentInput).max(5).default([]),
  prescriptionVerified: bool.default(false), notes: optStr(500),
  idempotencyKey: z.preprocess(blankToUndef, z.string().trim().min(8).max(100).optional()),
});
const orderBody = saleBody.omit({ payments: true });
const completeOrderBody = z.object({ payments: z.array(paymentInput).max(5).default([]) });
const voidBody = z.object({ reason: z.string().trim().min(3, 'Please give a reason').max(300) });
const orderStatus = z.object({
  status: z.enum(['completed', 'cancelled']), payments: z.array(paymentInput).max(5).default([]),
  reason: z.preprocess(blankToUndef, z.string().trim().min(3).max(300).optional()),
});
const cartQuote = z.object({
  items: z.array(z.object({ medicineId: objectId, quantity: qty })).min(1).max(100),
  discount: z.object({ type: z.enum(['none', 'percent', 'fixed']).default('none'), value: z.coerce.number().min(0).default(0) }).optional(),
});

/* ------------------------------ payments ----------------------------- */
const paymentCreate = z.object({
  saleId: optId, supplierId: optId, purchaseId: optId,
  method: z.enum(['cash', 'card', 'mfs']), amount: posMoney, provider: optStr(40), reference: optStr(80), note: optStr(300),
}).superRefine((v, ctx) => {
  if (!v.saleId && !v.supplierId) ctx.addIssue({ code: 'custom', path: ['saleId'], message: 'Provide saleId (customer payment) or supplierId (supplier payment)' });
  if (v.saleId && v.supplierId) ctx.addIssue({ code: 'custom', path: ['saleId'], message: 'Provide only one of saleId or supplierId' });
});

/* ------------------------------ expenses ----------------------------- */
const expense = z.object({
  title: reqStr(150, 2),
  category: z.enum(['Rent', 'Utilities', 'Salaries', 'Transport', 'Maintenance', 'Marketing', 'Licenses & Fees', 'Supplies', 'Insurance', 'Miscellaneous']),
  amount: posMoney, date: reqDate, description: optStr(500), paymentMethod: z.enum(['cash', 'card', 'mfs', 'bank']).default('cash'),
});

/* ------------------------------ settings ----------------------------- */
const settings = z.object({
  pharmacyName: reqStr(120, 2).optional(), logo: z.preprocess((v) => (v === null ? '' : v), z.string().max(300).optional()),
  address: z.string().trim().max(300).optional(), phone: z.string().trim().max(30).optional(),
  email: z.preprocess((v) => (v === '' ? '' : v), z.union([z.literal(''), z.string().trim().toLowerCase().email()])).optional(),
  currency: z.string().trim().min(3).max(3).toUpperCase().optional(), currencySymbol: z.string().max(4).optional(),
  timezone: z.string().refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Invalid timezone').optional(),
  dateFormat: z.enum(['DD-MM-YYYY', 'MM-DD-YYYY', 'YYYY-MM-DD']).optional(),
  invoice: z.object({ prefix: z.string().trim().min(1).max(8).optional(), footerNote: z.string().max(300).optional(), showLogo: z.boolean().optional() }).optional(),
  tax: z.object({ enabled: z.boolean().optional(), name: z.string().max(20).optional(), rate: z.coerce.number().min(0).max(100).optional() }).optional(),
  stockAlertThreshold: z.coerce.number().int().min(0).max(100000).optional(),
  expiryAlertDays: z.coerce.number().int().min(1).max(730).optional(),
  maxDiscountPercent: z.coerce.number().min(0).max(100).optional(),
});

module.exports = {
  objectId, idParam, listQuery, register, login, forgot, reset, changePassword, updateProfile,
  createUser, updateUser, updateRole, category, medicineCreate, medicineUpdate, medicineList,
  stockIn, stockOut, stockAdjust, stockTransfer, customer, supplier, purchaseCreate, purchaseUpdate,
  cancelBody, saleBody, orderBody, completeOrderBody, voidBody, orderStatus, cartQuote, paymentCreate, expense, settings,
};
