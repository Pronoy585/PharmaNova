const ApiError = require('../utils/ApiError');

/**
 * validate({ body, query, params }) — each is a zod schema.
 * Parsed (coerced + stripped) values replace the originals.
 */
const validate = (schemas) => (req, _res, next) => {
  const errors = [];
  for (const part of ['params', 'query', 'body']) {
    if (!schemas[part]) continue;
    const result = schemas[part].safeParse(req[part] || {});
    if (!result.success) {
      result.error.issues.forEach((i) =>
        errors.push({ field: [part === 'body' ? '' : part, ...i.path].filter(Boolean).join('.'), message: i.message })
      );
    } else if (part === 'query') {
      req.validatedQuery = result.data;
    } else {
      req[part] = result.data;
    }
  }
  if (errors.length) return next(ApiError.unprocessable('Validation failed', errors));
  next();
};

module.exports = validate;
