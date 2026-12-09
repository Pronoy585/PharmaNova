const ActivityLog = require('../models/ActivityLog');

/** Writes an audit record. Never throws — auditing must not break the request. */
async function logActivity(req, { action, entity, entityId, description, meta, user }) {
  try {
    const actor = user || (req && req.user);
    await ActivityLog.create({
      user: actor && actor._id,
      userName: actor && actor.name,
      action,
      entity,
      entityId: entityId ? String(entityId) : undefined,
      description,
      meta,
      ip: req && (req.ip || (req.connection && req.connection.remoteAddress)),
      userAgent: req && req.headers && String(req.headers['user-agent'] || '').slice(0, 250),
    });
  } catch (err) {
    console.error('[activity] failed to write audit log:', err.message);
  }
}

module.exports = { logActivity };
