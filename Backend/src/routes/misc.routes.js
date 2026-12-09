const express = require('express');
const c = require('../controllers/miscController');
const v = require('../validators');
const validate = require('../middleware/validate');
const { protect, authorize } = require('../middleware/auth');
const { uploadImage } = require('../middleware/upload');

const expenses = express.Router();
expenses.use(protect);
expenses.get('/', authorize('expenses:read'), validate({ query: v.listQuery }), c.listExpenses);
expenses.get('/categories', authorize('expenses:read'), c.expenseCategories);
expenses.get('/summary', authorize('expenses:read'), c.expenseSummary);
expenses.post('/', authorize('expenses:write'), validate({ body: v.expense }), c.createExpense);
expenses.put('/:id', authorize('expenses:write'), validate({ params: v.idParam, body: v.expense }), c.updateExpense);
expenses.delete('/:id', authorize('expenses:delete'), validate({ params: v.idParam }), c.deleteExpense);

const reports = express.Router();
reports.use(protect);
reports.get('/', authorize('reports:read'), c.reportTypes);
reports.get('/:type', authorize('reports:read'), c.report);

const notifications = express.Router();
notifications.use(protect);
notifications.get('/', authorize('notifications:read'), validate({ query: v.listQuery }), c.listNotifications);
notifications.get('/unread-count', authorize('notifications:read'), c.unreadCount);
notifications.post('/read-all', authorize('notifications:read'), c.markAllRead);
notifications.post('/scan', authorize('inventory:write', 'settings:write'), c.scanAlerts);
notifications.patch('/:id/read', authorize('notifications:read'), validate({ params: v.idParam }), c.markRead);
notifications.patch('/:id/unread', authorize('notifications:read'), validate({ params: v.idParam }), c.markUnread);

const dashboard = express.Router();
dashboard.use(protect);
dashboard.get('/', authorize('dashboard:read'), c.dashboard);

const settings = express.Router();
settings.use(protect);
settings.get('/public', c.publicSettings); // any logged-in user (POS needs tax/currency)
settings.get('/', authorize('settings:read'), c.getSettings);
settings.put('/', authorize('settings:write'), validate({ body: v.settings }), c.updateSettings);

const uploads = express.Router();
uploads.use(protect);
uploads.post('/image', authorize('medicines:write', 'settings:write'), uploadImage, c.uploadImage);

module.exports = { expenses, reports, notifications, dashboard, settings, uploads };
