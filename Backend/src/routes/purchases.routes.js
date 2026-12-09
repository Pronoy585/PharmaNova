const router = require('express').Router();
const c = require('../controllers/purchaseController');
const v = require('../validators');
const validate = require('../middleware/validate');
const { protect, authorize } = require('../middleware/auth');

router.use(protect);
router.get('/', authorize('purchases:read'), validate({ query: v.listQuery }), c.list);
router.post('/', authorize('purchases:write'), validate({ body: v.purchaseCreate }), c.create);
router.get('/:id', authorize('purchases:read'), validate({ params: v.idParam }), c.get);
router.put('/:id', authorize('purchases:write'), validate({ params: v.idParam, body: v.purchaseUpdate }), c.update);
router.post('/:id/receive', authorize('purchases:receive'), validate({ params: v.idParam }), c.receive);
router.post('/:id/cancel', authorize('purchases:cancel', 'purchases:write'), validate({ params: v.idParam, body: v.cancelBody }), c.cancel);
router.get('/:id/invoice', authorize('purchases:read'), validate({ params: v.idParam }), c.invoice);
router.get('/:id/invoice.pdf', authorize('purchases:read'), validate({ params: v.idParam }), c.invoicePdf);

module.exports = router;
