const express = require('express');
const c = require('../controllers/partyController');
const v = require('../validators');
const validate = require('../middleware/validate');
const { protect, authorize } = require('../middleware/auth');

const customers = express.Router();
customers.use(protect);
customers.get('/', authorize('customers:read'), validate({ query: v.listQuery }), c.listCustomers);
customers.post('/', authorize('customers:write'), validate({ body: v.customer }), c.createCustomer);
customers.get('/:id', authorize('customers:read'), validate({ params: v.idParam }), c.getCustomer);
customers.put('/:id', authorize('customers:write'), validate({ params: v.idParam, body: v.customer }), c.updateCustomer);
customers.delete('/:id', authorize('customers:delete'), validate({ params: v.idParam }), c.deleteCustomer);

const suppliers = express.Router();
suppliers.use(protect);
suppliers.get('/', authorize('suppliers:read'), validate({ query: v.listQuery }), c.listSuppliers);
suppliers.post('/', authorize('suppliers:write'), validate({ body: v.supplier }), c.createSupplier);
suppliers.get('/:id', authorize('suppliers:read'), validate({ params: v.idParam }), c.getSupplier);
suppliers.put('/:id', authorize('suppliers:write'), validate({ params: v.idParam, body: v.supplier }), c.updateSupplier);
suppliers.delete('/:id', authorize('suppliers:delete'), validate({ params: v.idParam }), c.deleteSupplier);

module.exports = { customers, suppliers };
