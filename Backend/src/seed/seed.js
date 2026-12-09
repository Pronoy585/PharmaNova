/**
 * Seed script.
 *   npm run seed            -> creates roles, settings, the Super Admin and demo data (only if the DB is empty of medicines)
 *   npm run seed -- --base  -> only roles, settings and the Super Admin (no demo data)
 *
 * This script intentionally has no database-reset option; existing pharmacy records are preserved.
 */
const mongoose = require('mongoose');
const { connectDB, disconnectDB } = require('../config/db');
const M = require('../models');
const { ensureBaseData } = require('../services/bootstrap');
const { ROLE_NAMES } = require('../utils/permissions');
const inventory = require('../services/inventoryService');
const sales = require('../services/salesService');
const purchases = require('../services/purchaseService');
const { syncAlerts } = require('../services/notificationService');

const args = process.argv.slice(2);
const DAY = 86400000;
const addDays = (n) => new Date(Date.now() + n * DAY);

const CATEGORIES = [
  ['Antibiotics', 'pill'], ['Pain Relievers', 'bandage'], ['Vitamins & Supplements', 'flask'], ['Antiviral Drugs', 'shield'],
  ['Diabetes Care', 'syringe'], ['Cardiovascular', 'heart'], ['Allergy Medication', 'flower'], ['Respiratory Medicines', 'wind'],
  ['Skin Care', 'droplet'], ['Gastrointestinal Medicines', 'stomach'],
];

// [name, generic, brand, category, manufacturer, form, strength, buy, sell, stock, min, rx]
const MEDICINES = [
  ['Paracetamol', 'Paracetamol', 'Napa', 'Pain Relievers', 'Beximco', 'Tablet', '500mg', 1.2, 2.0, 400, 50, false],
  ['Ibuprofen', 'Ibuprofen', 'Brufen', 'Pain Relievers', 'Abbott', 'Tablet', '200mg', 2.5, 4.0, 150, 30, false],
  ['Diclofenac', 'Diclofenac Sodium', 'Voltaren', 'Pain Relievers', 'Novartis', 'Tablet', '50mg', 3.0, 5.0, 8, 20, false],
  ['Amoxicillin', 'Amoxicillin', 'Moxacil', 'Antibiotics', 'Square', 'Capsule', '500mg', 6.0, 9.0, 220, 40, true],
  ['Azithromycin', 'Azithromycin', 'Zithrin', 'Antibiotics', 'Square', 'Tablet', '500mg', 22.0, 32.0, 90, 25, true],
  ['Ciprofloxacin', 'Ciprofloxacin', 'Ciprox', 'Antibiotics', 'Incepta', 'Tablet', '500mg', 9.0, 14.0, 0, 25, true],
  ['Vitamin C', 'Ascorbic Acid', 'Ceevit', 'Vitamins & Supplements', 'Square', 'Tablet', '500mg', 1.5, 3.0, 500, 60, false],
  ['Multivitamin', 'Multivitamin', 'Centrum', 'Vitamins & Supplements', 'Pfizer', 'Tablet', '1 tab', 8.0, 12.0, 120, 30, false],
  ['Acyclovir', 'Acyclovir', 'Zovirax', 'Antiviral Drugs', 'GSK', 'Tablet', '400mg', 7.0, 11.0, 70, 20, true],
  ['Oseltamivir', 'Oseltamivir', 'Tamiflu', 'Antiviral Drugs', 'Roche', 'Capsule', '75mg', 55.0, 80.0, 5, 10, true],
  ['Metformin', 'Metformin HCl', 'Glucophage', 'Diabetes Care', 'Merck', 'Tablet', '500mg', 2.0, 3.5, 300, 50, true],
  ['Insulin Glargine', 'Insulin Glargine', 'Lantus', 'Diabetes Care', 'Sanofi', 'Injection', '100IU/ml', 650.0, 820.0, 25, 10, true],
  ['Amlodipine', 'Amlodipine', 'Norvasc', 'Cardiovascular', 'Pfizer', 'Tablet', '5mg', 3.0, 5.0, 260, 40, true],
  ['Atorvastatin', 'Atorvastatin', 'Lipitor', 'Cardiovascular', 'Pfizer', 'Tablet', '20mg', 9.0, 15.0, 140, 30, true],
  ['Cetirizine', 'Cetirizine', 'Zyrtec', 'Allergy Medication', 'UCB', 'Tablet', '10mg', 1.8, 3.5, 380, 50, false],
  ['Fexofenadine', 'Fexofenadine', 'Allegra', 'Allergy Medication', 'Sanofi', 'Tablet', '120mg', 8.0, 13.0, 60, 20, false],
  ['Salbutamol Inhaler', 'Salbutamol', 'Ventolin', 'Respiratory Medicines', 'GSK', 'Inhaler', '100mcg', 180.0, 250.0, 35, 10, true],
  ['Montelukast', 'Montelukast', 'Singulair', 'Respiratory Medicines', 'MSD', 'Tablet', '10mg', 12.0, 19.0, 100, 25, true],
  ['Hydrocortisone Cream', 'Hydrocortisone', 'Cortizone', 'Skin Care', 'Johnson', 'Cream', '1%', 45.0, 70.0, 40, 10, false],
  ['Omeprazole', 'Omeprazole', 'Losec', 'Gastrointestinal Medicines', 'AstraZeneca', 'Capsule', '20mg', 4.0, 7.0, 310, 50, false],
  ['ORS Saline', 'Oral Rehydration Salts', 'Orsaline-N', 'Gastrointestinal Medicines', 'Square', 'Powder', '1 sachet', 4.0, 6.0, 200, 40, false],
];

async function main() {
  await connectDB();
  console.log(`[seed] connected to ${mongoose.connection.name}`);
  // Add declared indexes without dropping custom indexes from an existing database.\n  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
  await ensureBaseData();

  // ---- Super Admin
  const superRole = await M.Role.findOne({ name: ROLE_NAMES.SUPER_ADMIN });
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || 'admin@pharmanova.com').toLowerCase();
  let admin = await M.User.findOne({ email: adminEmail });
  if (!admin) {
    admin = await M.User.create({ name: 'PharmaNova Admin', email: adminEmail, password: process.env.SEED_ADMIN_PASSWORD || 'Admin@12345', role: superRole._id });
    console.log(`[seed] Super Admin created: ${adminEmail}`);
  } else {
    console.log(`[seed] Super Admin already exists: ${adminEmail}`);
  }
  if (args.includes('--base')) { await disconnectDB(); return; }
  if (await M.Medicine.countDocuments()) {
    console.log('[seed] medicines already exist — skipping demo data (existing data preserved)');
    await disconnectDB();
    return;
  }

  // ---- Staff for each role
  const roles = Object.fromEntries((await M.Role.find()).map((r) => [r.name, r._id]));
  const staff = [
    ['Admin User', 'manager@pharmanova.com', ROLE_NAMES.ADMIN],
    ['Dr. Rafiq Ahmed', 'pharmacist@pharmanova.com', ROLE_NAMES.PHARMACIST],
    ['Nadia Islam', 'inventory@pharmanova.com', ROLE_NAMES.INVENTORY_MANAGER],
    ['Karim Uddin', 'cashier@pharmanova.com', ROLE_NAMES.CASHIER],
  ];
  for (const [name, email, role] of staff) {
    if (!(await M.User.exists({ email }))) await M.User.create({ name, email, password: 'Staff@12345', role: roles[role] });
  }
  const cashier = await M.User.findOne({ email: 'cashier@pharmanova.com' });

  // ---- Categories (safe and repeatable)
const catId = {};

for (const [name, icon] of CATEGORIES) {
  const slug = M.MedicineCategory.slugify(name);

  const category = await M.MedicineCategory.findOneAndUpdate(
    { slug, isDeleted: false },
    {
      $setOnInsert: {
        name,
        slug,
        icon,
        description: `${name} products`,
        isDeleted: false
      }
    },
    {
      upsert: true,
      new: true,
      setDefaultsOnInsert: true
    }
  );

  catId[name] = category._id;
}

console.log(`[seed] ${Object.keys(catId).length} categories ready`);

  // ---- Suppliers
  const suppliers = await M.Supplier.create([
    { name: 'Square Distribution Ltd', contactPerson: 'Mahbub Alam', phone: '01711000111', email: 'sales@squaredist.example', address: 'Tejgaon, Dhaka', city: 'Dhaka' },
    { name: 'Beximco Wholesale', contactPerson: 'Sadia Khan', phone: '01811000222', email: 'orders@beximcow.example', address: 'Motijheel, Dhaka', city: 'Dhaka' },
    { name: 'Incepta Medical Supply', contactPerson: 'Tanvir Hasan', phone: '01911000333', address: 'Savar, Dhaka', city: 'Dhaka' },
  ]);

  // ---- Medicines with opening stock (via the same service the API uses)
  const meds = [];
  let i = 0;
  for (const [name, generic, brand, cat, mfr, form, strength, buy, sell, stock, min, rx] of MEDICINES) {
    i += 1;
    const seq = await M.Counter.next('medicine');
    const med = await M.Medicine.create({
      medicineId: `MED-${String(seq).padStart(6, '0')}`, name, genericName: generic, brandName: brand, category: catId[cat],
      manufacturer: mfr, dosageForm: form, strength, sku: `${name.replace(/[^A-Za-z]/g, '').slice(0, 5).toUpperCase()}-${strength.replace(/[^0-9a-z]/gi, '').toUpperCase()}`,
      barcode: `89012345${String(1000 + i)}`, purchasePrice: buy, sellingPrice: sell, minStockLevel: min,
      prescriptionRequired: rx, supplier: suppliers[i % suppliers.length]._id, description: `${generic} ${strength} ${form.toLowerCase()}`,
      createdBy: admin._id,
    });
    meds.push(med);
    if (stock > 0) {
      // Split stock across two batches to demonstrate FEFO
      const first = Math.ceil(stock * 0.4);
      await inventory.addStock({ medicineId: med._id, batchNumber: `B${2025}-${String(i).padStart(2, '0')}A`, quantity: first, purchasePrice: buy, expiryDate: addDays(150 + i * 7), type: 'opening', reason: 'Opening stock', user: admin });
      await inventory.addStock({ medicineId: med._id, batchNumber: `B${2026}-${String(i).padStart(2, '0')}B`, quantity: stock - first, purchasePrice: buy, expiryDate: addDays(540 + i * 11), type: 'opening', reason: 'Opening stock', user: admin });
    }
  }

  // A batch that expires soon (alert demo) and one already expired (expired-stock demo)
  const para = meds[0];
  await inventory.addStock({ medicineId: para._id, batchNumber: 'B2024-SOON', quantity: 30, purchasePrice: 1.2, expiryDate: addDays(35), type: 'opening', user: admin });
  const expiredBatch = await M.MedicineBatch.create({ medicine: meds[2]._id, batchNumber: 'B2023-OLD', quantity: 12, initialQuantity: 12, purchasePrice: 3.0, expiryDate: addDays(-20) });
  await inventory.recalcMedicine(meds[2]._id);
  console.log(`[seed] expired demo batch ${expiredBatch.batchNumber} is excluded from sellable stock`);

  // ---- Customers
  const customers = await M.Customer.create([
    { name: 'Abdul Karim', phone: '01712345678', email: 'karim@example.com', address: 'Dhanmondi, Dhaka' },
    { name: 'Fatima Begum', phone: '01812345679', address: 'Mirpur, Dhaka' },
    { name: 'Rahim Sheikh', phone: '01912345680', email: 'rahim@example.com', address: 'Uttara, Dhaka' },
    { name: 'Sultana Razia', phone: '01512345681', address: 'Banani, Dhaka' },
  ]);

  // ---- A received purchase (increases stock, creates a supplier balance) and an open PO
  const po = await purchases.createPurchase({
    user: admin,
    payload: {
      supplierId: String(suppliers[0]._id), status: 'ordered', notes: 'Monthly restock',
      items: [
        { medicineId: String(meds[3]._id), batchNumber: 'SQ-AMX-901', quantity: 200, purchasePrice: 6.0, expiryDate: addDays(700) },
        { medicineId: String(meds[5]._id), batchNumber: 'IN-CIP-114', quantity: 100, purchasePrice: 9.0, expiryDate: addDays(620) },
      ],
      payment: { method: 'cash', amount: 1000 },
    },
  });
  await purchases.receivePurchase({ id: po._id, user: admin });
  await purchases.createPurchase({
    user: admin,
    payload: { supplierId: String(suppliers[1]._id), status: 'ordered', items: [{ medicineId: String(meds[9]._id), batchNumber: 'BX-OSE-077', quantity: 40, purchasePrice: 55.0, expiryDate: addDays(500) }] },
  });

  // ---- Sales spread over the last 30 days (back-dated after creation so charts have history)
  const picks = [[0, 3], [1, 2], [6, 4], [14, 2], [19, 3], [10, 5], [12, 2], [4, 1], [7, 1], [20, 4], [3, 2]];
  let n = 0;
  for (let day = 29; day >= 0; day -= 1) {
    const salesToday = day % 3 === 0 ? 2 : 1;
    for (let s = 0; s < salesToday; s += 1) {
      n += 1;
      const items = [picks[(n * 3) % picks.length], picks[(n * 5 + 1) % picks.length]]
        .filter((p, idx, arr) => arr.findIndex((q) => q[0] === p[0]) === idx)
        .map(([m, q]) => ({ medicineId: String(meds[m]._id), quantity: q }));
      const needsRx = items.some((it) => meds.find((m) => String(m._id) === it.medicineId).prescriptionRequired);
      const discount = n % 4 === 0 ? { type: 'percent', value: 5 } : undefined;
      const { grandTotal } = await sales.priceCart({ items, discount, canUnlimitedDiscount: false });
      const method = ['cash', 'card', 'mfs'][n % 3];
      const { sale } = await sales.createSale({
        user: cashier, canUnlimitedDiscount: false,
        payload: {
          items, customerId: n % 2 ? String(customers[n % customers.length]._id) : undefined, prescriptionVerified: needsRx, discount,
          payments: [{ method, amount: grandTotal, ...(method === 'mfs' ? { provider: 'bKash', reference: `SEED-TRX-${n}` } : {}) }],
        },
      });
      const when = new Date(Date.now() - day * DAY - s * 3600000 * 2);
      await M.Sale.updateOne({ _id: sale._id }, { createdAt: when, completedAt: when });
    }
  }

  // ---- Expenses
  const expenses = [['Shop rent', 'Rent', 25000, 28], ['Electricity bill', 'Utilities', 4200, 20], ['Staff salaries', 'Salaries', 38000, 14], ['Delivery bike fuel', 'Transport', 1800, 9], ['Signboard repair', 'Maintenance', 2500, 4]];
  for (const [title, category, amount, ago] of expenses) {
    await M.Expense.create({ title, category, amount, date: addDays(-ago), paymentMethod: 'cash', createdBy: admin._id });
  }

  await syncAlerts();
  const counts = {
    medicines: await M.Medicine.countDocuments(), batches: await M.MedicineBatch.countDocuments(), sales: await M.Sale.countDocuments(),
    customers: await M.Customer.countDocuments(), notifications: await M.Notification.countDocuments(),
  };
  console.log('[seed] demo data created:', counts);
  console.log(`\nLogin as Super Admin: ${adminEmail} / ${process.env.SEED_ADMIN_PASSWORD || 'Admin@12345'}`);
  console.log('Other demo logins (password Staff@12345): manager@, pharmacist@, inventory@, cashier@ pharmanova.com');
  await disconnectDB();
}

main().catch(async (err) => {
  console.error('[seed] failed:', err);
  try { await disconnectDB(); } catch (_) { /* ignore */ }
  process.exit(1);
});
