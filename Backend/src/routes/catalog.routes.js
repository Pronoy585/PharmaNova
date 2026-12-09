const express = require('express');
const med = require('../controllers/medicineController');
const cat = require('../controllers/categoryController');
const v = require('../validators');
const validate = require('../middleware/validate');
const { protect, authorize } = require('../middleware/auth');
const { uploadCsv } = require('../middleware/upload');

/* /api/medicines */
const medicines = express.Router();
medicines.use(protect);
medicines.get('/', authorize('medicines:read'), validate({ query: v.medicineList }), med.list);
medicines.get('/summary', authorize('medicines:read'), med.summary);
medicines.get('/manufacturers', authorize('medicines:read'), med.manufacturers);
medicines.get('/export', authorize('medicines:export'), validate({ query: v.medicineList }), med.exportCsv);
medicines.get('/import-template', authorize('medicines:import'), med.importTemplate);
medicines.post('/import', authorize('medicines:import'), uploadCsv, med.importCsv);
medicines.post('/', authorize('medicines:write'), validate({ body: v.medicineCreate }), med.create);
medicines.get('/:id', authorize('medicines:read'), validate({ params: v.idParam }), med.get);
medicines.put('/:id', authorize('medicines:write'), validate({ params: v.idParam, body: v.medicineUpdate }), med.update);
medicines.delete('/:id', authorize('medicines:delete'), validate({ params: v.idParam }), med.remove);

/* /api/categories */
const categories = express.Router();
categories.use(protect);
categories.get('/', authorize('categories:read'), cat.list);
categories.post('/', authorize('categories:write'), validate({ body: v.category }), cat.create);
categories.put('/:id', authorize('categories:write'), validate({ params: v.idParam, body: v.category }), cat.update);
categories.delete('/:id', authorize('categories:delete'), validate({ params: v.idParam }), cat.remove);

module.exports = { medicines, categories };
