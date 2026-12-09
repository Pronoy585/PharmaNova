process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-0123456789abcdef0123456789';
process.env.ALLOW_PUBLIC_REGISTRATION = 'true';

const mongoose = require('mongoose');
const request = require('supertest');

const TEST_URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/pharmacy_test?replicaSet=rs0&directConnection=true';

const { connectDB } = require('../src/config/db');
const app = require('../src/app');
const M = require('../src/models');
const { ensureBaseData } = require('../src/services/bootstrap');
const { ROLE_NAMES } = require('../src/utils/permissions');

async function setup() {
  await connectDB(TEST_URI);
  await mongoose.connection.dropDatabase();
  await mongoose.syncIndexes();
  await ensureBaseData();
}

async function teardown() {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

const api = () => request(app);

/** Creates a user directly with the given role and returns { user, token }. */
async function loginAs(roleName, email = `${roleName.replace(/\s/g, '').toLowerCase()}@test.com`) {
  const role = await M.Role.findOne({ name: roleName });
  let user = await M.User.findOne({ email });
  if (!user) user = await M.User.create({ name: `${roleName} User`, email, password: 'Passw0rd!x', role: role._id });
  const res = await api().post('/api/auth/login').send({ email, password: 'Passw0rd!x' });
  if (res.status !== 200) throw new Error(`login failed ${res.status} ${JSON.stringify(res.body)}`);
  return { user, token: res.body.data.token };
}

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const future = (days) => new Date(Date.now() + days * 86400000).toISOString();

async function makeCategory(token, name = 'Test Category') {
  const res = await api().post('/api/categories').set(auth(token)).send({ name });
  return res.body.data;
}

async function makeMedicine(token, categoryId, overrides = {}) {
  const body = {
    name: 'Paracetamol', categoryId, sku: `SKU-${Math.random().toString(36).slice(2, 8)}`, purchasePrice: 2, sellingPrice: 5,
    minStockLevel: 5, stockQuantity: 0, ...overrides,
  };
  const res = await api().post('/api/medicines').set(auth(token)).send(body);
  if (res.status !== 201) throw new Error(`makeMedicine failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

async function addStock(token, medicineId, batchNumber, quantity, days, extra = {}) {
  const res = await api().post('/api/inventory/stock-in').set(auth(token)).send({
    medicineId, batchNumber, quantity, expiryDate: future(days), purchasePrice: 2, ...extra,
  });
  if (res.status !== 201) throw new Error(`addStock failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

module.exports = { setup, teardown, api, loginAs, auth, future, makeCategory, makeMedicine, addStock, M, ROLE_NAMES, mongoose };
