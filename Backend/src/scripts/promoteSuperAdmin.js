/**
 * Explicit operator command to promote an existing account to Super Admin.
 * Usage: npm run promote-super-admin -- user@example.com
 * Requires direct access to the backend environment and MongoDB.
 */
const { connectDB, disconnectDB } = require('../config/db');
const M = require('../models');
const { ensureBaseData } = require('../services/bootstrap');
const { ROLE_NAMES } = require('../utils/permissions');

async function main() {
  const email = String(process.argv[2] || '').trim().toLowerCase();
  if (!email) throw new Error('Usage: npm run promote-super-admin -- user@example.com');

  await connectDB();
  await ensureBaseData();
  const user = await M.User.findOne({ email });
  if (!user) throw new Error(`No account found for ${email}`);
  const role = await M.Role.findOne({ name: ROLE_NAMES.SUPER_ADMIN });
  if (!role) throw new Error('Super Admin role is not initialized');
  if (String(user.role) !== String(role._id)) {
    user.role = role._id;
    await user.save();
    console.log(`Promoted ${email} to Super Admin. Existing password and business data were not changed.`);
  } else {
    console.log(`${email} is already Super Admin. No changes made.`);
  }
}

main()
  .catch((err) => { console.error('[promote-super-admin] failed:', err.message); process.exitCode = 1; })
  .finally(async () => { await disconnectDB().catch(() => {}); });
