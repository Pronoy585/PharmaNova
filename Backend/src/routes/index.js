const router = require('express').Router();
const mongoose = require('mongoose');

const { medicines, categories } = require('./catalog.routes');
const { inventory, batches } = require('./inventory.routes');
const { customers, suppliers } = require('./parties.routes');
const { sales, orders, payments } = require('./sales.routes');
const { expenses, reports, notifications, dashboard, settings, uploads } = require('./misc.routes');

router.get('/health', (_req, res) => {
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  const db = states[mongoose.connection.readyState] || 'unknown';
  res.status(db === 'connected' ? 200 : 503).json({
    success: db === 'connected',
    message: db === 'connected' ? 'API is healthy' : 'Database not connected',
    data: { status: db === 'connected' ? 'ok' : 'degraded', database: db, uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() },
  });
});

router.use('/auth', require('./auth.routes'));
router.use('/users', require('./users.routes'));
router.use('/medicines', medicines);
router.use('/categories', categories);
router.use('/inventory', inventory);
router.use('/batches', batches);
router.use('/customers', customers);
router.use('/suppliers', suppliers);
router.use('/purchases', require('./purchases.routes'));
router.use('/sales', sales);
router.use('/orders', orders);
router.use('/payments', payments);
router.use('/expenses', expenses);
router.use('/reports', reports);
router.use('/notifications', notifications);
router.use('/dashboard', dashboard);
router.use('/settings', settings);
router.use('/uploads', uploads);

module.exports = router;
