const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const hpp = require('hpp');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const mongoSanitize = require('express-mongo-sanitize');

const env = require('./config/env');
const routes = require('./routes');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const { apiLimiter } = require('./middleware/security');
const { UPLOAD_DIR } = require('./middleware/upload');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', env.isProd ? 1 : false);

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } })); // allow the SPA to show /uploads images
app.use(
  cors({
    origin(origin, cb) {
      if (!origin || env.CLIENT_URL.includes(origin)) return cb(null, true);
      return cb(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
  })
);
if (!env.isTest) app.use(morgan(env.isProd ? 'combined' : 'dev'));

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(cookieParser());
app.use(mongoSanitize()); // strips $ and . operators from user input
app.use(hpp({ whitelist: ['status', 'type'] }));

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', index: false, dotfiles: 'deny' }));
app.use('/api', apiLimiter, routes);

app.get('/', (_req, res) => res.json({ success: true, message: 'Pharmacy Management System API', docs: '/api/health' }));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
