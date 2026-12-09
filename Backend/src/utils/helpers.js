const mongoose = require('mongoose');
const ApiError = require('./ApiError');

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const ok = (res, data = null, message = 'OK', status = 200, meta) => {
  const body = { success: true, message, data };
  if (meta) body.meta = meta;
  return res.status(status).json(body);
};

const created = (res, data, message = 'Created') => ok(res, data, message, 201);

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === String(id);

const assertId = (id, label = 'id') => {
  if (!isValidId(id)) throw ApiError.badRequest(`Invalid ${label}`);
  return id;
};

/** Parses ?page=&limit=&sort=field:asc into safe values. */
function parsePagination(query, { defaultLimit = 10, maxLimit = 100 } = {}) {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || defaultLimit, 1), maxLimit);
  return { page, limit, skip: (page - 1) * limit };
}

function parseSort(sortParam, allowed, fallback = { createdAt: -1 }) {
  if (!sortParam || typeof sortParam !== 'string') return fallback;
  const [field, dir] = sortParam.split(':');
  if (!allowed.includes(field)) return fallback;
  return { [field]: dir === 'asc' ? 1 : -1, _id: -1 };
}

const pageMeta = (page, limit, total) => ({
  page,
  limit,
  total,
  totalPages: Math.max(Math.ceil(total / limit), 1),
  hasNext: page * limit < total,
  hasPrev: page > 1,
});

/**
 * Runs `fn(session)` inside a MongoDB transaction when the deployment supports it
 * (replica set / Atlas). On a standalone server transactions are impossible, so the
 * function runs without a session. Callers must pass `session` to every query.
 */
async function withTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    try {
      await session.withTransaction(async () => {
        result = await fn(session);
      });
      return result;
    } catch (err) {
      const msg = String(err && err.message);
      const unsupported =
        err && (err.code === 20 || /Transaction numbers are only allowed|replica set|does not support transactions/i.test(msg));
      if (unsupported) {
        return await fn(null);
      }
      throw err;
    }
  } finally {
    session.endSession();
  }
}

const sess = (session) => (session ? { session } : {});

const DEFAULT_TZ = 'Asia/Dhaka';

/** Offset (ms) of a timezone from UTC at a given instant. */
function tzOffsetMs(date, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const o = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second);
  return asUtc - (date.getTime() - date.getMilliseconds());
}

/** Calendar date parts of an instant as seen in a timezone. */
function zonedParts(date, tz = DEFAULT_TZ) {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}

/** The instant a given calendar day (y,m,d) starts in the timezone. */
function zonedMidnight(y, m, d, tz = DEFAULT_TZ) {
  const guess = Date.UTC(y, m - 1, d);
  return new Date(guess - tzOffsetMs(new Date(guess), tz));
}

const startOfDay = (d = new Date(), tz = DEFAULT_TZ) => { const p = zonedParts(d, tz); return zonedMidnight(p.y, p.m, p.d, tz); };
const endOfDay = (d = new Date(), tz = DEFAULT_TZ) => { const p = zonedParts(d, tz); return new Date(zonedMidnight(p.y, p.m, p.d + 1, tz).getTime() - 1); };

/** Resolves dashboard/report date filters in the pharmacy's timezone. */
function resolveRange(range = 'month', from, to, tz = DEFAULT_TZ) {
  const now = new Date();
  const p = zonedParts(now, tz);
  let start; let end = endOfDay(now, tz);
  switch (range) {
    case 'today': start = startOfDay(now, tz); break;
    case 'week': {
      const dow = (new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() + 6) % 7; // Monday start
      start = zonedMidnight(p.y, p.m, p.d - dow, tz);
      break;
    }
    case 'year': start = zonedMidnight(p.y, 1, 1, tz); break;
    case 'custom': {
      if (!from || !to) throw ApiError.badRequest('Custom range requires from and to dates');
      const f = new Date(from); const t = new Date(to);
      if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw ApiError.badRequest('Invalid date range');
      const fp = zonedParts(/^\d{4}-\d{2}-\d{2}$/.test(from) ? new Date(`${from}T12:00:00Z`) : f, /^\d{4}-\d{2}-\d{2}$/.test(from) ? 'UTC' : tz);
      const tp = zonedParts(/^\d{4}-\d{2}-\d{2}$/.test(to) ? new Date(`${to}T12:00:00Z`) : t, /^\d{4}-\d{2}-\d{2}$/.test(to) ? 'UTC' : tz);
      start = zonedMidnight(fp.y, fp.m, fp.d, tz);
      end = new Date(zonedMidnight(tp.y, tp.m, tp.d + 1, tz).getTime() - 1);
      if (start > end) throw ApiError.badRequest('"from" must not be after "to"');
      break;
    }
    case 'month':
    default: start = zonedMidnight(p.y, p.m, 1, tz);
  }
  return { start, end };
}

module.exports = {
  asyncHandler, ok, created, round2, escapeRegex, isValidId, assertId,
  parsePagination, parseSort, pageMeta, withTransaction, sess,
  startOfDay, endOfDay, resolveRange, zonedParts, zonedMidnight, DEFAULT_TZ,
};
