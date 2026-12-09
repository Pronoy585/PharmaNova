const express = require('express');
const c = require('../controllers/salesController');
const v = require('../validators');
const validate = require('../middleware/validate');
const { protect, authorize } = require('../middleware/auth');

/* /api/sales */
const sales = express.Router();
sales.use(protect);
sales.get('/', authorize('sales:read'), validate({ query: v.listQuery }), c.list);
sales.post('/quote', authorize('sales:create'), validate({ body: v.cartQuote }), c.quote);
sales.post('/', authorize('sales:create'), validate({ body: v.saleBody }), c.create);
sales.get('/:id', authorize('sales:read'), validate({ params: v.idParam }), c.get);
sales.get('/:id/invoice', authorize('sales:read'), validate({ params: v.idParam }), c.invoice);
sales.get('/:id/invoice.pdf', authorize('sales:read'), validate({ params: v.idParam }), c.invoicePdf);
sales.post('/:id/cancel', authorize('sales:refund', 'orders:write'), validate({ params: v.idParam, body: v.voidBody }), c.void);
sales.post('/:id/refund', authorize('sales:refund'), validate({ params: v.idParam, body: v.voidBody }), c.void);

/* /api/orders */
const orders = express.Router();
orders.use(protect);
orders.get('/', authorize('orders:read'), validate({ query: v.listQuery }), c.listOrders);
orders.get('/counts', authorize('orders:read'), c.orderCounts);
orders.post('/', authorize('orders:write'), validate({ body: v.orderBody }), c.createOrder);
orders.get('/:id', authorize('orders:read'), validate({ params: v.idParam }), c.get);
orders.patch('/:id/status', authorize('orders:write'), validate({ params: v.idParam, body: v.orderStatus }), c.updateOrderStatus);
orders.get('/:id/invoice', authorize('orders:read'), validate({ params: v.idParam }), c.invoice);
orders.get('/:id/invoice.pdf', authorize('orders:read'), validate({ params: v.idParam }), c.invoicePdf);

/* /api/payments */
const payments = express.Router();
payments.use(protect);
payments.get('/', authorize('payments:read'), validate({ query: v.listQuery }), c.listPayments);
payments.post('/', authorize('payments:write'), validate({ body: v.paymentCreate }), c.createPayment);

module.exports = { sales, orders, payments };
