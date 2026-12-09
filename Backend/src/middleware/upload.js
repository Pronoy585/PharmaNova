const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const ApiError = require('../utils/ApiError');

const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

// Magic-byte signatures so a renamed file with a fake mimetype is rejected
const SIGNATURES = {
  '.jpg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  '.png': (b) => b[0] === 0x89 && b.slice(1, 4).toString() === 'PNG',
  '.webp': (b) => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP',
};

const imageUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => cb(null, `${crypto.randomBytes(16).toString('hex')}${IMAGE_TYPES[file.mimetype] || '.bin'}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!IMAGE_TYPES[file.mimetype]) return cb(ApiError.badRequest('Only JPG, PNG or WEBP images are allowed'));
    cb(null, true);
  },
}).single('file');

/** Wraps multer and verifies the real file signature after saving. */
const uploadImage = (req, res, next) => {
  imageUpload(req, res, (err) => {
    if (err) return next(err);
    if (!req.file) return next(ApiError.badRequest('No file uploaded (field name: file)'));
    const ext = path.extname(req.file.filename);
    const head = Buffer.alloc(12);
    const fd = fs.openSync(req.file.path, 'r');
    fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    if (!SIGNATURES[ext] || !SIGNATURES[ext](head)) {
      fs.unlink(req.file.path, () => {});
      return next(ApiError.badRequest('File content does not match an allowed image type'));
    }
    next();
  });
};

// CSV import: kept in memory, small and validated by extension/mimetype
const uploadCsv = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const okType = /csv|excel|text\/plain/.test(file.mimetype) || file.originalname.toLowerCase().endsWith('.csv');
    if (!okType) return cb(ApiError.badRequest('Only CSV files are allowed'));
    cb(null, true);
  },
}).single('file');

module.exports = { uploadImage, uploadCsv, UPLOAD_DIR };
