const Role = require('../models/Role');
const Permission = require('../models/Permission');
const PharmacySetting = require('../models/PharmacySetting');
const { DEFAULT_ROLES, ALL_PERMISSIONS } = require('../utils/permissions');

/**
 * Idempotent bootstrap: permission catalogue, the five system roles and the settings document.
 * Existing roles keep any permission customisations made by an admin (only created when missing).
 */
async function ensureBaseData() {
  for (const key of ALL_PERMISSIONS) {
    const [resource, action] = key.split(':');
    await Permission.updateOne({ key }, { $setOnInsert: { key, resource, action } }, { upsert: true });
  }
  for (const r of DEFAULT_ROLES) {
    await Role.updateOne({ name: r.name }, { $setOnInsert: r }, { upsert: true });
  }
  await PharmacySetting.get();
}

module.exports = { ensureBaseData };
