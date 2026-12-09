const { setup, teardown, api, loginAs, auth, future, makeCategory, makeMedicine, addStock, M, ROLE_NAMES } = require('./helpers');

let admin; let cashier; let inv; let cat;

beforeAll(async () => {
  await setup();
  admin = (await loginAs(ROLE_NAMES.SUPER_ADMIN, 'sa@test.com')).token;
  cashier = (await loginAs(ROLE_NAMES.CASHIER)).token;
  inv = (await loginAs(ROLE_NAMES.INVENTORY_MANAGER)).token;
  cat = await makeCategory(admin, 'Pain Relievers');
});
afterAll(teardown);

const sell = (token, body) => api().post('/api/sales').set(auth(token)).send(body);
const stockOf = async (id) => (await M.Medicine.findById(id)).stockQuantity;
const batchQty = async (medId, bn) => (await M.MedicineBatch.findOne({ medicine: medId, batchNumber: bn })).quantity;

describe('Medicine management', () => {
  test('create, read, update, soft-delete with unique SKU / barcode and price validation', async () => {
    const med = await makeMedicine(admin, cat._id, { name: 'Ibuprofen', sku: 'ibu-200', barcode: '111222333', purchasePrice: 2, sellingPrice: 4 });
    expect(med.sku).toBe('IBU-200');
    expect(med.medicineId).toMatch(/^MED-\d{6}$/);

    const dupSku = await api().post('/api/medicines').set(auth(admin)).send({ name: 'X', categoryId: cat._id, sku: 'IBU-200', purchasePrice: 1, sellingPrice: 2 });
    expect(dupSku.status).toBe(409);
    const dupBarcode = await api().post('/api/medicines').set(auth(admin)).send({ name: 'X', categoryId: cat._id, sku: 'OTHER', barcode: '111222333', purchasePrice: 1, sellingPrice: 2 });
    expect(dupBarcode.status).toBe(409);

    const neg = await api().post('/api/medicines').set(auth(admin)).send({ name: 'X', categoryId: cat._id, sku: 'NEG', purchasePrice: -1, sellingPrice: 2 });
    expect(neg.status).toBe(422);
    const loss = await api().post('/api/medicines').set(auth(admin)).send({ name: 'X', categoryId: cat._id, sku: 'LOSS', purchasePrice: 10, sellingPrice: 2 });
    expect(loss.status).toBe(422);

    const upd = await api().put(`/api/medicines/${med._id}`).set(auth(admin)).send({ sellingPrice: 6 });
    expect(upd.status).toBe(200);
    expect(upd.body.data.sellingPrice).toBe(6);
    const badUpd = await api().put(`/api/medicines/${med._id}`).set(auth(admin)).send({ sellingPrice: 1, purchasePrice: 3 });
    expect(badUpd.status).toBe(422);

    expect((await api().delete(`/api/medicines/${med._id}`).set(auth(admin))).status).toBe(200);
    expect((await api().get(`/api/medicines/${med._id}`).set(auth(admin))).status).toBe(404);
    // SKU becomes reusable after deletion
    await makeMedicine(admin, cat._id, { sku: 'IBU-200' });
  });

  test('opening stock creates a batch + inventory transaction; search, filter, sort and pagination work', async () => {
    const med = await makeMedicine(admin, cat._id, { name: 'Zinc Tablets', sku: 'ZINC-1', stockQuantity: 40, batchNumber: 'zn-1', expiryDate: future(300) });
    expect(med.stockQuantity).toBe(40);
    expect(await M.InventoryTransaction.countDocuments({ medicine: med._id, type: 'opening', quantity: 40 })).toBe(1);

    for (let i = 0; i < 12; i += 1) await makeMedicine(admin, cat._id, { name: `Bulk ${String(i).padStart(2, '0')}`, sku: `BULK-${i}` });
    const page1 = await api().get('/api/medicines?limit=5&page=1&sort=name:asc').set(auth(admin));
    expect(page1.body.data).toHaveLength(5);
    expect(page1.body.meta.totalPages).toBeGreaterThanOrEqual(3);
    const page2 = await api().get('/api/medicines?limit=5&page=2&sort=name:asc').set(auth(admin));
    expect(page2.body.data[0]._id).not.toBe(page1.body.data[0]._id);

    const search = await api().get('/api/medicines?search=zinc').set(auth(admin));
    expect(search.body.data.map((m) => m.name)).toContain('Zinc Tablets');
    expect((await api().get('/api/medicines?search=.*').set(auth(admin))).body.data).toHaveLength(0); // regex is escaped
    const inStock = await api().get('/api/medicines?stock=in&limit=100').set(auth(admin));
    expect(inStock.body.data.every((m) => m.stockQuantity > m.minStockLevel)).toBe(true);
    const out = await api().get('/api/medicines?stock=out&limit=100').set(auth(admin));
    expect(out.body.data.every((m) => m.stockQuantity === 0)).toBe(true);
  });

  test('CSV export and import (with per-row error reporting)', async () => {
    const exp = await api().get('/api/medicines/export').set(auth(admin));
    expect(exp.status).toBe(200);
    expect(exp.headers['content-type']).toMatch(/text\/csv/);
    expect(exp.text).toMatch(/medicineId/);

    const csv = [
      'name,category,sku,purchasePrice,sellingPrice,stockQuantity,batchNumber,expiryDate,minStockLevel',
      `Imported One,Pain Relievers,IMP-1,1,2,10,IB1,${future(400).slice(0, 10)},5`,
      'Bad Category,Nope,IMP-2,1,2,0,,,5',
      'Bad Price,Pain Relievers,IMP-3,5,2,0,,,5',
      `Imported One Dup,Pain Relievers,IMP-1,1,2,0,,,5`,
    ].join('\n');
    const res = await api().post('/api/medicines/import').set(auth(admin)).attach('file', Buffer.from(csv), 'meds.csv');
    expect(res.status).toBe(200);
    expect(res.body.data.created).toBe(1);
    expect(res.body.data.failed).toHaveLength(3);
    expect(await stockOf((await M.Medicine.findOne({ sku: 'IMP-1' }))._id)).toBe(10);

    const notCsv = await api().post('/api/medicines/import').set(auth(admin)).attach('file', Buffer.from('x'), 'x.exe');
    expect(notCsv.status).toBe(400);
  });

  test('deleting a category that is in use is blocked', async () => {
    const res = await api().delete(`/api/categories/${cat._id}`).set(auth(admin));
    expect(res.status).toBe(409);
  });
});

describe('Inventory: batches, FEFO, expiry and history', () => {
  let med;
  beforeAll(async () => {
    med = await makeMedicine(admin, cat._id, { name: 'FEFO Drug', sku: 'FEFO-1', sellingPrice: 10, purchasePrice: 4 });
    await addStock(inv, med._id, 'LATE', 50, 400, { purchasePrice: 5 });
    await addStock(inv, med._id, 'EARLY', 20, 60, { purchasePrice: 3 });
    await addStock(inv, med._id, 'MID', 30, 200, { purchasePrice: 4 });
  });

  test('stock is tracked per batch and totals update the medicine', async () => {
    expect(await stockOf(med._id)).toBe(100);
    const hist = await api().get(`/api/inventory/history?medicine=${med._id}`).set(auth(inv));
    expect(hist.body.meta.total).toBe(3);
    expect(hist.body.data.every((t) => t.type === 'stock_in' && t.quantity > 0)).toBe(true);
  });

  test('cannot add stock that is already expired or with invalid quantity', async () => {
    const expired = await api().post('/api/inventory/stock-in').set(auth(inv)).send({ medicineId: med._id, batchNumber: 'OLD', quantity: 5, expiryDate: future(-5) });
    expect(expired.status).toBe(422);
    const zero = await api().post('/api/inventory/stock-in').set(auth(inv)).send({ medicineId: med._id, batchNumber: 'Z', quantity: 0, expiryDate: future(50) });
    expect(zero.status).toBe(422);
    const frac = await api().post('/api/inventory/stock-in').set(auth(inv)).send({ medicineId: med._id, batchNumber: 'Z', quantity: 1.5, expiryDate: future(50) });
    expect(frac.status).toBe(422);
  });

  test('a sale takes stock First-Expiry-First-Out and records batch allocations & real cost', async () => {
    const res = await sell(cashier, { items: [{ medicineId: med._id, quantity: 35 }], payments: [{ method: 'cash', amount: 350 }] });
    expect(res.status).toBe(201);
    expect(await batchQty(med._id, 'EARLY')).toBe(0); // 20 taken from the earliest batch
    expect(await batchQty(med._id, 'MID')).toBe(15); // remaining 15 from the next
    expect(await batchQty(med._id, 'LATE')).toBe(50);
    expect(await stockOf(med._id)).toBe(65);
    const item = res.body.data.items[0];
    expect(item.allocations.map((a) => [a.batchNumber, a.quantity])).toEqual([['EARLY', 20], ['MID', 15]]);
    expect(item.costPrice).toBeCloseTo((20 * 3 + 15 * 4) / 35, 2);
    expect(res.body.data.costOfGoods).toBe(120);
    const sales = await M.InventoryTransaction.find({ medicine: med._id, type: 'sale' });
    expect(sales.reduce((s, t) => s + t.quantity, 0)).toBe(-35);
  });

  test('stock out, adjustment and transfer keep batch totals consistent and never go negative', async () => {
    const mid = await M.MedicineBatch.findOne({ medicine: med._id, batchNumber: 'MID' });
    const tooMany = await api().post('/api/inventory/stock-out').set(auth(inv)).send({ batchId: mid._id, quantity: 999, reason: 'oops' });
    expect(tooMany.status).toBe(422);
    expect(await batchQty(med._id, 'MID')).toBe(15);

    const out = await api().post('/api/inventory/stock-out').set(auth(inv)).send({ batchId: mid._id, quantity: 5, reason: 'Damaged in storage', type: 'damaged' });
    expect(out.status).toBe(200);
    const adj = await api().post('/api/inventory/adjust').set(auth(inv)).send({ batchId: mid._id, newQuantity: 8, reason: 'Stock-take recount' });
    expect(adj.status).toBe(200);
    expect(await batchQty(med._id, 'MID')).toBe(8);
    expect((await api().post('/api/inventory/adjust').set(auth(inv)).send({ batchId: mid._id, newQuantity: -1, reason: 'bad' })).status).toBe(422);

    const late = await M.MedicineBatch.findOne({ medicine: med._id, batchNumber: 'LATE' });
    const tr = await api().post('/api/inventory/transfer').set(auth(inv)).send({ batchId: late._id, quantity: 10, toLocation: 'Sales Floor' });
    expect(tr.status).toBe(200);
    expect(await M.MedicineBatch.findOne({ medicine: med._id, batchNumber: 'LATE', location: 'Sales Floor' }).then((b) => b.quantity)).toBe(10);
    expect(await stockOf(med._id)).toBe(8 + 50); // transfer does not change total stock
    expect(await M.InventoryTransaction.countDocuments({ medicine: med._id, type: { $in: ['transfer_in', 'transfer_out'] } })).toBe(2);
    const same = await api().post('/api/inventory/transfer').set(auth(inv)).send({ batchId: late._id, quantity: 1, toLocation: 'Main Store' });
    expect(same.status).toBe(422);
  });

  test('expired batches are never sold and do not count as sellable stock', async () => {
    const m = await makeMedicine(admin, cat._id, { name: 'Expired Only', sku: 'EXP-1' });
    await M.MedicineBatch.create({ medicine: m._id, batchNumber: 'DEAD', quantity: 50, initialQuantity: 50, purchasePrice: 1, expiryDate: new Date(Date.now() - 86400000) });
    await api().post('/api/inventory/refresh').set(auth(inv));
    expect(await stockOf(m._id)).toBe(0);
    const res = await sell(cashier, { items: [{ medicineId: m._id, quantity: 1 }], payments: [{ method: 'cash', amount: 100 }] });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/out of stock|expired/i);
    expect(await batchQty(m._id, 'DEAD')).toBe(50);

    const alerts = await api().get('/api/inventory/alerts').set(auth(inv));
    expect(alerts.body.data.expired.some((b) => b.batchNumber === 'DEAD')).toBe(true);
    const dispose = await M.MedicineBatch.findOne({ batchNumber: 'DEAD' });
    const disp = await api().post('/api/inventory/stock-out').set(auth(inv)).send({ batchId: dispose._id, quantity: 50, reason: 'Expired disposal', type: 'expired_disposal' });
    expect(disp.status).toBe(200);
    expect((await M.MedicineBatch.findById(dispose._id)).status).toBe('disposed');
  });

  test('low stock and out of stock alerts + notifications are created once (no duplicates)', async () => {
    const m = await makeMedicine(admin, cat._id, { name: 'Almost Gone', sku: 'LOW-1', minStockLevel: 10 });
    await addStock(inv, m._id, 'L1', 4, 100);
    const { syncAlerts } = require('../src/services/notificationService');
    await syncAlerts();
    const again = await syncAlerts();
    expect(again).toBe(0);
    const low = await M.Notification.find({ type: 'low_stock', message: /Almost Gone/ });
    expect(low).toHaveLength(1);
    const list = await api().get('/api/notifications?unread=true').set(auth(cashier));
    expect(list.body.meta.unread).toBeGreaterThan(0);
    const id = list.body.data[0]._id;
    expect((await api().patch(`/api/notifications/${id}/read`).set(auth(cashier))).status).toBe(200);
    const after = await api().get('/api/notifications/unread-count').set(auth(cashier));
    expect(after.body.data.unread).toBe(list.body.meta.unread - 1);
    // per-user read state: admin still sees it unread
    const adminList = await api().get('/api/notifications?limit=100').set(auth(admin));
    expect(adminList.body.data.find((n) => n._id === id).isRead).toBe(false);
    expect((await api().post('/api/notifications/read-all').set(auth(cashier))).status).toBe(200);
  });
});

describe('POS and sales', () => {
  let med; let rxMed;
  beforeAll(async () => {
    med = await makeMedicine(admin, cat._id, { name: 'POS Drug', sku: 'POS-1', sellingPrice: 20, purchasePrice: 8, barcode: '999000111' });
    await addStock(inv, med._id, 'P1', 100, 300, { purchasePrice: 8 });
    rxMed = await makeMedicine(admin, cat._id, { name: 'Rx Drug', sku: 'RX-1', sellingPrice: 50, purchasePrice: 20, prescriptionRequired: true });
    await addStock(inv, rxMed._id, 'R1', 10, 300, { purchasePrice: 20 });
  });

  test('barcode search finds the medicine', async () => {
    const res = await api().get('/api/medicines?barcode=999000111').set(auth(cashier));
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].name).toBe('POS Drug');
  });

  test('prices come from the database — client supplied prices/totals are ignored', async () => {
    const res = await sell(cashier, {
      items: [{ medicineId: med._id, quantity: 3, unitPrice: 0.01, price: 0.01, lineTotal: 0.03 }],
      grandTotal: 0.03, subtotal: 0.03, payments: [{ method: 'cash', amount: 60 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.subtotal).toBe(60);
    expect(res.body.data.grandTotal).toBe(60);
    expect(res.body.data.items[0].unitPrice).toBe(20);
  });

  test('quote endpoint calculates subtotal, discount, tax and total on the server', async () => {
    await api().put('/api/settings').set(auth(admin)).send({ tax: { enabled: true, name: 'VAT', rate: 10 } });
    const q = await api().post('/api/sales/quote').set(auth(cashier)).send({ items: [{ medicineId: med._id, quantity: 5 }], discount: { type: 'percent', value: 10 } });
    expect(q.status).toBe(200);
    expect(q.body.data.subtotal).toBe(100);
    expect(q.body.data.discountAmount).toBe(10);
    expect(q.body.data.taxAmount).toBe(9); // 10% of (100 - 10)
    expect(q.body.data.grandTotal).toBe(99);
    await api().put('/api/settings').set(auth(admin)).send({ tax: { enabled: false, rate: 0 } });
  });

  test('cannot oversell and a failed multi-item sale changes nothing (atomic)', async () => {
    const before = await stockOf(med._id);
    const res = await sell(cashier, {
      items: [{ medicineId: med._id, quantity: 5 }, { medicineId: rxMed._id, quantity: 999 }], prescriptionVerified: true,
      payments: [{ method: 'cash', amount: 100000 }],
    });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/Insufficient stock/);
    expect(await stockOf(med._id)).toBe(before);
    expect(await M.Sale.countDocuments({ status: 'pending' })).toBe(0);
  });

  test('validation: empty cart, zero/negative/fractional quantity, unknown medicine', async () => {
    expect((await sell(cashier, { items: [], payments: [] })).status).toBe(422);
    for (const q of [0, -2, 1.5]) {
      expect((await sell(cashier, { items: [{ medicineId: med._id, quantity: q }], payments: [{ method: 'cash', amount: 100 }] })).status).toBe(422);
    }
    expect((await sell(cashier, { items: [{ medicineId: '507f1f77bcf86cd799439011', quantity: 1 }], payments: [{ method: 'cash', amount: 100 }] })).status).toBe(422);
  });

  test('prescription medicines need prescription verification', async () => {
    const no = await sell(cashier, { items: [{ medicineId: rxMed._id, quantity: 1 }], payments: [{ method: 'cash', amount: 50 }] });
    expect(no.status).toBe(422);
    expect(no.body.message).toMatch(/prescription/i);
    const yes = await sell(cashier, { items: [{ medicineId: rxMed._id, quantity: 1 }], prescriptionVerified: true, payments: [{ method: 'cash', amount: 50 }] });
    expect(yes.status).toBe(201);
  });

  test('discounts are validated; large discounts need the unlimited_discount permission', async () => {
    const tooBig = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], discount: { type: 'fixed', value: 25 }, payments: [{ method: 'cash', amount: 20 }] });
    expect(tooBig.status).toBe(422); // more than the subtotal
    const over100 = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], discount: { type: 'percent', value: 150 }, payments: [] });
    expect(over100.status).toBe(422);
    const needsApproval = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], discount: { type: 'percent', value: 50 }, payments: [{ method: 'cash', amount: 10 }] });
    expect(needsApproval.status).toBe(403);
    const manager = await sell(admin, { items: [{ medicineId: med._id, quantity: 1 }], discount: { type: 'percent', value: 50 }, payments: [{ method: 'cash', amount: 10 }] });
    expect(manager.status).toBe(201);
    expect(manager.body.data.grandTotal).toBe(10);
  });

  test('payments: change for cash, exact for card, MFS needs provider+reference, unique MFS trx id, underpay blocked for walk-ins', async () => {
    const cash = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], payments: [{ method: 'cash', amount: 50 }] });
    expect(cash.body.data.changeGiven).toBe(30);
    expect(cash.body.data.paymentStatus).toBe('paid');

    const cardOver = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], payments: [{ method: 'card', amount: 50 }] });
    expect(cardOver.status).toBe(422);

    const mfsNoRef = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], payments: [{ method: 'mfs', amount: 20 }] });
    expect(mfsNoRef.status).toBe(422);
    const mfs = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], payments: [{ method: 'mfs', provider: 'bKash', reference: 'TRX123', amount: 20 }] });
    expect(mfs.status).toBe(201);
    const reuse = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], payments: [{ method: 'mfs', provider: 'bKash', reference: 'TRX123', amount: 20 }] });
    expect(reuse.status).toBe(409);

    const split = await sell(cashier, { items: [{ medicineId: med._id, quantity: 2 }], payments: [{ method: 'cash', amount: 15 }, { method: 'card', amount: 25 }] });
    expect(split.status).toBe(201);

    const under = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], payments: [{ method: 'cash', amount: 5 }] });
    expect(under.status).toBe(422);
    expect(under.body.message).toMatch(/paid in full/i);
  });

  test('stock failure after a payment error leaves no partial data (transaction rollback)', async () => {
    const before = await stockOf(med._id);
    const sales = await M.Sale.countDocuments();
    const pays = await M.Payment.countDocuments();
    await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], payments: [{ method: 'mfs', provider: 'bKash', reference: 'TRX123', amount: 20 }] }); // duplicate trx
    expect(await stockOf(med._id)).toBe(before);
    expect(await M.Sale.countDocuments()).toBe(sales);
    expect(await M.Payment.countDocuments()).toBe(pays);
  });

  test('the same sale submitted twice (idempotency key) is processed once', async () => {
    const before = await stockOf(med._id);
    const body = { items: [{ medicineId: med._id, quantity: 2 }], payments: [{ method: 'cash', amount: 40 }], idempotencyKey: 'dup-key-12345' };
    const [a, b] = await Promise.all([sell(cashier, body), sell(cashier, body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.invoiceNumber).toBe(b.body.data.invoiceNumber);
    expect(await stockOf(med._id)).toBe(before - 2);
    expect(await M.Sale.countDocuments({ idempotencyKey: 'dup-key-12345' })).toBe(1);
  });

  test('concurrent sales of the last units never oversell', async () => {
    const m = await makeMedicine(admin, cat._id, { name: 'Last Units', sku: 'LAST-1', sellingPrice: 10, purchasePrice: 5 });
    await addStock(inv, m._id, 'LU1', 5, 300);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      sell(cashier, { items: [{ medicineId: m._id, quantity: 1 }], payments: [{ method: 'cash', amount: 10 }], idempotencyKey: `race-${i}-xxxxxx` })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    expect(await stockOf(m._id)).toBe(0);
    expect(await batchQty(m._id, 'LU1')).toBe(0);
  });

  test('customer sale with credit: balance due is tracked and collected through payments API', async () => {
    const cust = (await api().post('/api/customers').set(auth(cashier)).send({ name: 'Credit Customer', phone: '01700000001' })).body.data;
    const dup = await api().post('/api/customers').set(auth(cashier)).send({ name: 'Other', phone: '01700000001' });
    expect(dup.status).toBe(409);

    const sale = await sell(cashier, { items: [{ medicineId: med._id, quantity: 5 }], customerId: cust._id, payments: [{ method: 'cash', amount: 40 }] });
    expect(sale.status).toBe(201);
    expect(sale.body.data.paymentStatus).toBe('partial');
    let c = await M.Customer.findById(cust._id);
    expect(c.dueBalance).toBe(60);
    expect(c.totalPurchaseAmount).toBe(100);

    const over = await api().post('/api/payments').set(auth(admin)).send({ saleId: sale.body.data._id, method: 'cash', amount: 100 });
    expect(over.status).toBe(422);
    const pay = await api().post('/api/payments').set(auth(admin)).send({ saleId: sale.body.data._id, method: 'cash', amount: 60 });
    expect(pay.status).toBe(201);
    c = await M.Customer.findById(cust._id);
    expect(c.dueBalance).toBe(0);
    expect((await M.Sale.findById(sale.body.data._id)).paymentStatus).toBe('paid');
    expect((await api().post('/api/payments').set(auth(admin)).send({ saleId: sale.body.data._id, method: 'cash', amount: 1 })).status).toBe(409);

    // customer with a balance cannot be deleted; history is available
    const hist = await api().get(`/api/customers/${cust._id}`).set(auth(cashier));
    expect(hist.body.data.purchaseHistory).toHaveLength(1);
  });

  test('refund returns units to the ORIGINAL batches, records a refund payment and reverses customer totals', async () => {
    const m = await makeMedicine(admin, cat._id, { name: 'Refundable', sku: 'REF-1', sellingPrice: 10, purchasePrice: 4 });
    await addStock(inv, m._id, 'RA', 5, 100);
    await addStock(inv, m._id, 'RB', 20, 400);
    const cust = (await api().post('/api/customers').set(auth(admin)).send({ name: 'Refund Customer', phone: '01700000002' })).body.data;
    const sale = (await sell(cashier, { items: [{ medicineId: m._id, quantity: 8 }], customerId: cust._id, payments: [{ method: 'cash', amount: 80 }] })).body.data;
    expect(await batchQty(m._id, 'RA')).toBe(0);
    expect(await batchQty(m._id, 'RB')).toBe(17);

    // a cashier has no refund permission
    expect((await api().post(`/api/sales/${sale._id}/refund`).set(auth(cashier)).send({ reason: 'changed mind' })).status).toBe(403);
    expect((await api().post(`/api/sales/${sale._id}/refund`).set(auth(admin)).send({})).status).toBe(422); // reason required

    const ref = await api().post(`/api/sales/${sale._id}/refund`).set(auth(admin)).send({ reason: 'Customer returned medicine' });
    expect(ref.status).toBe(200);
    expect(ref.body.data.status).toBe('refunded');
    expect(await batchQty(m._id, 'RA')).toBe(5);
    expect(await batchQty(m._id, 'RB')).toBe(20);
    expect(await stockOf(m._id)).toBe(25);
    expect(await M.Payment.findOne({ sale: sale._id, type: 'refund' }).then((p) => p.amount)).toBe(80);
    const c = await M.Customer.findById(cust._id);
    expect(c.totalPurchaseAmount).toBe(0);
    expect(c.totalOrders).toBe(0);
    expect(await M.InventoryTransaction.countDocuments({ medicine: m._id, type: 'sale_return' })).toBe(2);
    expect(await M.ActivityLog.countDocuments({ action: 'refund' })).toBeGreaterThan(0);

    // cannot refund twice
    expect((await api().post(`/api/sales/${sale._id}/refund`).set(auth(admin)).send({ reason: 'again' })).status).toBe(409);
  });

  test('invoice JSON and PDF are generated; cashier only sees own sales', async () => {
    const s = await sell(cashier, { items: [{ medicineId: med._id, quantity: 1 }], payments: [{ method: 'cash', amount: 20 }] });
    const id = s.body.data._id;
    const inv1 = await api().get(`/api/sales/${id}/invoice`).set(auth(cashier));
    expect(inv1.status).toBe(200);
    expect(inv1.body.data.sale.invoiceNumber).toMatch(/^INV-\d{4}-\d{6}$/);
    const pdf = await api().get(`/api/sales/${id}/invoice.pdf`).set(auth(cashier)).buffer(true).parse((res, cb) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.slice(0, 4).toString()).toBe('%PDF');

    const other = (await loginAs(ROLE_NAMES.CASHIER, 'cashier2@test.com')).token;
    expect((await api().get(`/api/sales/${id}`).set(auth(other))).status).toBe(403);
    const list = await api().get('/api/sales').set(auth(other));
    expect(list.body.data).toHaveLength(0);
    expect((await api().get('/api/sales').set(auth(admin))).body.data.length).toBeGreaterThan(0);
  });
});

describe('Orders', () => {
  test('pending order does not touch stock; completing deducts stock; cancelling a pending order needs no refund', async () => {
    const m = await makeMedicine(admin, cat._id, { name: 'Order Drug', sku: 'ORD-1', sellingPrice: 10, purchasePrice: 4 });
    await addStock(inv, m._id, 'O1', 10, 200);
    const o = await api().post('/api/orders').set(auth(cashier)).send({ items: [{ medicineId: m._id, quantity: 4 }] });
    expect(o.status).toBe(201);
    expect(o.body.data.status).toBe('pending');
    expect(await stockOf(m._id)).toBe(10);

    const counts = await api().get('/api/orders/counts').set(auth(cashier));
    expect(counts.body.data.pending).toBeGreaterThan(0);
    const pend = await api().get('/api/orders?status=pending').set(auth(cashier));
    expect(pend.body.data.every((x) => x.status === 'pending')).toBe(true);

    const done = await api().patch(`/api/orders/${o.body.data._id}/status`).set(auth(cashier)).send({ status: 'completed', payments: [{ method: 'cash', amount: 40 }] });
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe('completed');
    expect(await stockOf(m._id)).toBe(6);
    expect((await api().patch(`/api/orders/${o.body.data._id}/status`).set(auth(cashier)).send({ status: 'completed', payments: [{ method: 'cash', amount: 40 }] })).status).toBe(409);

    const o2 = await api().post('/api/orders').set(auth(cashier)).send({ items: [{ medicineId: m._id, quantity: 2 }] });
    const cancelled = await api().patch(`/api/orders/${o2.body.data._id}/status`).set(auth(cashier)).send({ status: 'cancelled', reason: 'Customer left' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    expect(await stockOf(m._id)).toBe(6);
    const cancelledList = await api().get('/api/orders?status=cancelled').set(auth(cashier));
    expect(cancelledList.body.data.length).toBeGreaterThan(0);
  });
});

describe('Purchases and suppliers', () => {
  let supplier; let med;
  beforeAll(async () => {
    supplier = (await api().post('/api/suppliers').set(auth(inv)).send({ name: 'Acme Pharma', phone: '01800000000', contactPerson: 'Joe' })).body.data;
    med = await makeMedicine(admin, cat._id, { name: 'Purchased Drug', sku: 'PUR-1', sellingPrice: 30, purchasePrice: 10 });
  });

  test('create purchase order: totals computed, stock unchanged until received', async () => {
    const res = await api().post('/api/purchases').set(auth(inv)).send({
      supplierId: supplier._id, discountAmount: 50, taxAmount: 20,
      items: [{ medicineId: med._id, batchNumber: 'pb-1', quantity: 100, purchasePrice: 10, expiryDate: future(500) }, { medicineId: med._id, batchNumber: 'pb-2', quantity: 50, purchasePrice: 12, expiryDate: future(700) }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.poNumber).toMatch(/^PO-\d{4}-\d{6}$/);
    expect(res.body.data.subtotal).toBe(1600);
    expect(res.body.data.totalAmount).toBe(1570);
    expect(await stockOf(med._id)).toBe(0);
    global.po = res.body.data;
  });

  test('validation: expired items, missing supplier, bad quantity', async () => {
    const base = { supplierId: supplier._id, items: [{ medicineId: med._id, batchNumber: 'X', quantity: 1, purchasePrice: 1, expiryDate: future(10) }] };
    expect((await api().post('/api/purchases').set(auth(inv)).send({ ...base, items: [{ ...base.items[0], expiryDate: future(-1) }] })).status).toBe(422);
    expect((await api().post('/api/purchases').set(auth(inv)).send({ ...base, supplierId: '507f1f77bcf86cd799439011' })).status).toBe(422);
    expect((await api().post('/api/purchases').set(auth(inv)).send({ ...base, items: [{ ...base.items[0], quantity: 0 }] })).status).toBe(422);
    expect((await api().post('/api/purchases').set(auth(inv)).send({ ...base, items: [] })).status).toBe(422);
  });

  test('receiving increases stock by batch, updates supplier balance and cannot be done twice', async () => {
    const res = await api().post(`/api/purchases/${global.po._id}/receive`).set(auth(inv));
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('received');
    expect(await stockOf(med._id)).toBe(150);
    expect(await batchQty(med._id, 'PB-1')).toBe(100);
    expect(await batchQty(med._id, 'PB-2')).toBe(50);
    expect(await M.InventoryTransaction.countDocuments({ medicine: med._id, type: 'purchase' })).toBe(2);
    const s = await M.Supplier.findById(supplier._id);
    expect(s.outstandingBalance).toBe(1570);
    expect(s.totalPurchased).toBe(1570);

    expect((await api().post(`/api/purchases/${global.po._id}/receive`).set(auth(inv))).status).toBe(409);
    expect(await stockOf(med._id)).toBe(150);
    expect((await api().post(`/api/purchases/${global.po._id}/cancel`).set(auth(inv)).send({ reason: 'too late' })).status).toBe(409);
    expect((await api().put(`/api/purchases/${global.po._id}`).set(auth(inv)).send({ notes: 'edit' })).status).toBe(409);
  });

  test('supplier payments reduce the outstanding balance and cannot exceed it', async () => {
    expect((await api().post('/api/payments').set(auth(admin)).send({ supplierId: supplier._id, purchaseId: global.po._id, method: 'cash', amount: 5000 })).status).toBe(422);
    const pay = await api().post('/api/payments').set(auth(admin)).send({ supplierId: supplier._id, purchaseId: global.po._id, method: 'cash', amount: 570 });
    expect(pay.status).toBe(201);
    let s = await M.Supplier.findById(supplier._id);
    expect(s.outstandingBalance).toBe(1000);
    expect((await M.Purchase.findById(global.po._id)).paymentStatus).toBe('partial');
    await api().post('/api/payments').set(auth(admin)).send({ supplierId: supplier._id, purchaseId: global.po._id, method: 'card', amount: 1000 });
    s = await M.Supplier.findById(supplier._id);
    expect(s.outstandingBalance).toBe(0);
    expect((await M.Purchase.findById(global.po._id)).paymentStatus).toBe('paid');
    const detail = await api().get(`/api/suppliers/${supplier._id}`).set(auth(inv));
    expect(detail.body.data.paymentRecords).toHaveLength(2);
    expect(detail.body.data.purchaseHistory).toHaveLength(1);
  });

  test('draft purchases can be edited and cancelled; purchase invoice PDF renders', async () => {
    const draft = await api().post('/api/purchases').set(auth(inv)).send({ supplierId: supplier._id, status: 'draft', items: [{ medicineId: med._id, batchNumber: 'D1', quantity: 10, purchasePrice: 10, expiryDate: future(300) }] });
    expect(draft.status).toBe(201);
    expect((await api().post(`/api/purchases/${draft.body.data._id}/receive`).set(auth(inv))).status).toBe(409); // must be ordered first
    const upd = await api().put(`/api/purchases/${draft.body.data._id}`).set(auth(inv)).send({ status: 'ordered', items: [{ medicineId: med._id, batchNumber: 'D1', quantity: 20, purchasePrice: 10, expiryDate: future(300) }] });
    expect(upd.status).toBe(200);
    expect(upd.body.data.totalAmount).toBe(200);
    const pdf = await api().get(`/api/purchases/${draft.body.data._id}/invoice.pdf`).set(auth(inv)).buffer(true).parse((res, cb) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.body.slice(0, 4).toString()).toBe('%PDF');
    const cancel = await api().post(`/api/purchases/${draft.body.data._id}/cancel`).set(auth(inv)).send({ reason: 'Supplier out of stock' });
    expect(cancel.body.data.status).toBe('cancelled');
    expect((await api().delete(`/api/suppliers/${supplier._id}`).set(auth(admin))).status).toBe(200); // balance is zero, nothing open
  });
});

describe('Expenses, dashboard and reports', () => {
  test('expense CRUD and monthly summary', async () => {
    const e = await api().post('/api/expenses').set(auth(admin)).send({ title: 'Shop rent', category: 'Rent', amount: 500, date: new Date().toISOString(), paymentMethod: 'cash' });
    expect(e.status).toBe(201);
    expect((await api().post('/api/expenses').set(auth(admin)).send({ title: 'Bad', category: 'Rent', amount: -5, date: new Date().toISOString() })).status).toBe(422);
    expect((await api().put(`/api/expenses/${e.body.data._id}`).set(auth(admin)).send({ title: 'Shop rent', category: 'Rent', amount: 600, date: new Date().toISOString() })).body.data.amount).toBe(600);
    const sum = await api().get('/api/expenses/summary').set(auth(admin));
    expect(sum.body.data.yearTotal).toBeGreaterThanOrEqual(600);
    expect((await api().delete(`/api/expenses/${e.body.data._id}`).set(auth(admin))).status).toBe(200);
    await api().post('/api/expenses').set(auth(admin)).send({ title: 'Rent', category: 'Rent', amount: 100, date: new Date().toISOString() });
  });

  test('dashboard statistics are computed from the database', async () => {
    const res = await api().get('/api/dashboard?range=year').set(auth(admin));
    expect(res.status).toBe(200);
    const d = res.body.data;
    const completed = await M.Sale.find({ status: 'completed' });
    expect(d.stats.totalSales).toBe(completed.length);
    expect(d.stats.totalRevenue).toBeCloseTo(completed.reduce((s, x) => s + x.grandTotal, 0), 2);
    expect(d.stats.totalProducts).toBe(await M.Medicine.countDocuments({ isDeleted: false }));
    expect(d.stats.outOfStock).toBe(await M.Medicine.countDocuments({ isDeleted: false, stockQuantity: 0 }));
    expect(d.stats.todaySales).toBeGreaterThan(0);
    const dayInDhaka = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Dhaka', day: 'numeric' }).format(new Date()));
    expect(d.charts.monthly).toHaveLength(dayInDhaka); // month-to-date, one point per day
    expect(d.charts.weekly).toHaveLength(7);
    expect(d.charts.yearly.length).toBeGreaterThanOrEqual(1);
    expect(d.charts.topSelling[0].quantity).toBeGreaterThan(0);
    expect(d.charts.trend.reduce((s, p) => s + p.sales, 0)).toBeCloseTo(d.stats.totalRevenue, 2);
    expect(d.categories.length).toBeGreaterThan(0);
    for (const range of ['today', 'week', 'month']) expect((await api().get(`/api/dashboard?range=${range}`).set(auth(admin))).status).toBe(200);
    const custom = await api().get(`/api/dashboard?range=custom&from=${new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`).set(auth(admin));
    expect(custom.status).toBe(200);
    expect((await api().get('/api/dashboard?range=custom').set(auth(admin))).status).toBe(400);
    expect((await api().get('/api/dashboard?range=custom&from=2026-02-01&to=2026-01-01').set(auth(admin))).status).toBe(400);
  });

  test('profit & loss separates gross and net profit using real batch costs, discounts, refunds and expenses', async () => {
    const m = await makeMedicine(admin, cat._id, { name: 'PL Drug', sku: 'PL-1', sellingPrice: 100, purchasePrice: 60 });
    await addStock(inv, m._id, 'PL1', 100, 300, { purchasePrice: 60 });
    const baseline = (await api().get('/api/reports/profit-loss?range=year').set(auth(admin))).body.data.totals;

    const s1 = (await sell(admin, { items: [{ medicineId: m._id, quantity: 10 }], discount: { type: 'fixed', value: 50 }, payments: [{ method: 'cash', amount: 950 }] })).body.data;
    const s2 = (await sell(admin, { items: [{ medicineId: m._id, quantity: 5 }], payments: [{ method: 'cash', amount: 500 }] })).body.data;
    await api().post(`/api/sales/${s2._id}/refund`).set(auth(admin)).send({ reason: 'Returned' });
    await api().post('/api/expenses').set(auth(admin)).send({ title: 'Extra', category: 'Utilities', amount: 100, date: new Date().toISOString() });

    const after = (await api().get('/api/reports/profit-loss?range=year').set(auth(admin))).body.data.totals;
    // Only s1 remains net: revenue 1000 - 50 discount = 950, COGS 600 => gross profit 350, expenses 100 => net 250
    expect(s1.costOfGoods).toBe(600);
    expect(after.netSales - baseline.netSales).toBeCloseTo(950, 2);
    expect(after.cogs - baseline.cogs).toBeCloseTo(600, 2);
    expect(after.grossProfit - baseline.grossProfit).toBeCloseTo(350, 2);
    expect(after.expenses - baseline.expenses).toBeCloseTo(100, 2);
    expect(after.netProfit - baseline.netProfit).toBeCloseTo(250, 2);
    expect(after.grossProfit).not.toBe(after.netProfit);
  });

  test('every report type returns data and exports to CSV and PDF', async () => {
    const types = (await api().get('/api/reports').set(auth(admin))).body.data;
    expect(types).toHaveLength(11);
    for (const t of types) {
      const json = await api().get(`/api/reports/${t}`).set(auth(admin));
      expect(json.status).toBe(200);
      expect(json.body.data.columns.length).toBeGreaterThan(0);
      const csv = await api().get(`/api/reports/${t}?format=csv`).set(auth(admin));
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
    }
    const pdf = await api().get('/api/reports/sales-daily?format=pdf').set(auth(admin)).buffer(true).parse((res, cb) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.body.slice(0, 4).toString()).toBe('%PDF');
    expect((await api().get('/api/reports/not-a-report').set(auth(admin))).status).toBe(404);
  });

  test('daily sales report totals match the sales collection', async () => {
    const rep = (await api().get('/api/reports/sales-daily?range=year').set(auth(admin))).body.data;
    const completed = await M.Sale.find({ status: 'completed' });
    expect(rep.rows.reduce((s, r) => s + r.total, 0)).toBeCloseTo(completed.reduce((s, x) => s + x.grandTotal, 0), 2);
    expect(rep.rows.reduce((s, r) => s + r.orders, 0)).toBe(completed.length);
  });

  test('CSV export neutralises spreadsheet formula injection', async () => {
    await makeMedicine(admin, cat._id, { name: '=HYPERLINK("http://evil")', sku: 'INJ-1' });
    const csv = await api().get('/api/medicines/export').set(auth(admin));
    expect(csv.text).toMatch(/'=HYPERLINK/);
  });
});

describe('Settings, users and audit', () => {
  test('settings update is validated and applies currency/timezone', async () => {
    const res = await api().put('/api/settings').set(auth(admin)).send({ pharmacyName: 'My Pharmacy', currency: 'BDT', timezone: 'Asia/Dhaka', invoice: { prefix: 'rx' } });
    expect(res.status).toBe(200);
    expect(res.body.data.invoice.prefix).toBe('RX');
    expect((await api().put('/api/settings').set(auth(admin)).send({ timezone: 'Mars/Base' })).status).toBe(422);
    expect((await api().put('/api/settings').set(auth(admin)).send({ tax: { rate: 500 } })).status).toBe(422);
    await api().put('/api/settings').set(auth(admin)).send({ invoice: { prefix: 'INV' } });
  });

  test('image upload accepts real images only', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const ok = await api().post('/api/uploads/image').set(auth(admin)).attach('file', png, { filename: 'a.png', contentType: 'image/png' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.url).toMatch(/^\/uploads\/[a-f0-9]{32}\.png$/);
    const fake = await api().post('/api/uploads/image').set(auth(admin)).attach('file', Buffer.from('<?php echo 1; ?>'), { filename: 'a.png', contentType: 'image/png' });
    expect(fake.status).toBe(400);
    const wrongType = await api().post('/api/uploads/image').set(auth(admin)).attach('file', Buffer.from('hello'), { filename: 'a.txt', contentType: 'text/plain' });
    expect(wrongType.status).toBe(400);
    require('fs').unlinkSync(require('path').join(__dirname, '..', ok.body.data.url));
  });

  test('user management: create, deactivate, activity logs and last login', async () => {
    const roles = await M.Role.find();
    const pharmacist = roles.find((r) => r.name === ROLE_NAMES.PHARMACIST);
    const u = await api().post('/api/users').set(auth(admin)).send({ name: 'New Pharmacist', email: 'np@test.com', password: 'Passw0rd!x', roleId: String(pharmacist._id) });
    expect(u.status).toBe(201);
    expect(u.body.data.password).toBeUndefined();
    const login = await api().post('/api/auth/login').send({ email: 'np@test.com', password: 'Passw0rd!x' });
    expect(login.status).toBe(200);
    expect((await M.User.findOne({ email: 'np@test.com' })).lastLogin).toBeTruthy();
    expect((await api().put(`/api/users/${u.body.data._id}`).set(auth(admin)).send({ isActive: false })).status).toBe(200);
    expect((await api().post('/api/auth/login').send({ email: 'np@test.com', password: 'Passw0rd!x' })).status).toBe(403);
    const logs = await api().get('/api/users/activity-logs?limit=50').set(auth(admin));
    expect(logs.body.data.map((l) => l.action)).toEqual(expect.arrayContaining(['login', 'sale']));
    expect((await api().get('/api/users/activity-logs').set(auth(cashier))).status).toBe(403);
  });

  test('unknown routes return a JSON 404 and invalid ids a 422', async () => {
    const nf = await api().get('/api/nothing-here');
    expect(nf.status).toBe(404);
    expect(nf.body.success).toBe(false);
    expect((await api().get('/api/medicines/not-an-id').set(auth(admin))).status).toBe(422);
  });
});
