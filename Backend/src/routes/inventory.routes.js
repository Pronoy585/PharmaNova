const express = require('express');
const c = require('../controllers/inventoryController');
const v = require('../validators');
const validate = require('../middleware/validate');
const { protect, authorize } = require('../middleware/auth');

/* /api/inventory */
const inventory = express.Router();
inventory.use(protect);
inventory.get('/alerts', authorize('inventory:read'), c.alerts);
inventory.get('/history', authorize('inventory:read'), validate({ query: v.listQuery }), c.history);
inventory.post('/stock-in', authorize('inventory:write'), validate({ body: v.stockIn }), c.stockIn);
inventory.post('/stock-out', authorize('inventory:write'), validate({ body: v.stockOut }), c.stockOut);
inventory.post('/adjust', authorize('inventory:write'), validate({ body: v.stockAdjust }), c.adjust);
inventory.post('/transfer', authorize('inventory:write'), validate({ body: v.stockTransfer }), c.transfer);
inventory.post('/refresh', authorize('inventory:write'), c.refresh);

/* /api/batches */
const batches = express.Router();
batches.use(protect);
batches.get('/', authorize('batches:read', 'inventory:read'), validate({ query: v.listQuery }), c.batches);
batches.get('/locations', authorize('batches:read', 'inventory:read'), c.locations);

module.exports = { inventory, batches };
