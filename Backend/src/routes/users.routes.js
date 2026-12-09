const router = require('express').Router();
const c = require('../controllers/userController');
const v = require('../validators');
const validate = require('../middleware/validate');
const { protect, authorize } = require('../middleware/auth');

router.use(protect);

router.get('/roles', authorize('users:read', 'roles:read'), c.roles);
router.get('/permissions', authorize('roles:read', 'roles:manage'), c.permissionCatalogue);
router.put('/roles/:id', authorize('roles:manage'), validate({ params: v.idParam, body: v.updateRole }), c.updateRole);
router.get('/activity-logs', authorize('activity:read'), validate({ query: v.listQuery }), c.activityLogs);

router.get('/', authorize('users:read'), validate({ query: v.listQuery }), c.list);
router.post('/', authorize('users:write'), validate({ body: v.createUser }), c.create);
router.get('/:id', authorize('users:read'), validate({ params: v.idParam }), c.get);
router.put('/:id', authorize('users:write'), validate({ params: v.idParam, body: v.updateUser }), c.update);
router.delete('/:id', authorize('users:delete'), validate({ params: v.idParam }), c.remove);

module.exports = router;
