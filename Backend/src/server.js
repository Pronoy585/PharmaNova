const env = require('./config/env');
const { connectDB } = require('./config/db');
const app = require('./app');
const { ensureBaseData } = require('./services/bootstrap');
const { recalcAll } = require('./services/inventoryService');
const { syncAlerts } = require('./services/notificationService');

// Make sure every model's indexes exist before serving traffic
require('./models');
const mongoose = require('mongoose');

async function maintenance() {
  try {
    await recalcAll(); // expired batches stop counting as sellable stock
    await syncAlerts();
  } catch (err) {
    console.error('[maintenance] failed:', err.message);
  }
}

async function start() {
  try {
    await connectDB();
    console.log(`[db] connected to ${mongoose.connection.host}/${mongoose.connection.name}`);

    // Repair legacy medicine documents before building the unique medicineId index.
    // Older records may have medicineId=null/missing, which causes E11000 when
    // MongoDB creates the unique index. Stable IDs preserve existing records.
    const Medicine = require('./models/Medicine');
    const legacyMedicines = await Medicine.collection.find({
      $or: [
        { medicineId: null },
        { medicineId: { $exists: false } },
        { medicineId: '' },
      ],
    }).project({ _id: 1 }).toArray();

    for (const medicine of legacyMedicines) {
      await Medicine.collection.updateOne(
        { _id: medicine._id, $or: [
          { medicineId: null },
          { medicineId: { $exists: false } },
          { medicineId: '' },
        ] },
        { $set: { medicineId: `MED-LEGACY-${medicine._id.toString()}` } }
      );
    }

    // Repair duplicate non-empty IDs too, retaining every medicine document.
    const duplicateIds = await Medicine.collection.aggregate([
      { $match: { medicineId: { $type: 'string', $ne: '' } } },
      { $group: { _id: '$medicineId', ids: { $push: '$_id' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ]).toArray();
    let repairedDuplicates = 0;
    for (const group of duplicateIds) {
      // Keep the first document's existing ID; assign stable IDs to the rest.
      for (const duplicateId of group.ids.slice(1)) {
        await Medicine.collection.updateOne(
          { _id: duplicateId, medicineId: group._id },
          { $set: { medicineId: `MED-LEGACY-${duplicateId.toString()}` } }
        );
        repairedDuplicates += 1;
      }
    }
    if (legacyMedicines.length || repairedDuplicates) {
      console.log(`[migration] repaired ${legacyMedicines.length} missing and ${repairedDuplicates} duplicate medicine ID(s)`);
    }

    // Create declared indexes without dropping custom/legacy indexes from the user's database.
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));
    await ensureBaseData();
  } catch (err) {
    console.error('[startup] Could not start:', err.message);
    console.error('Check MONGODB_URI in Backend/.env and that MongoDB is running.');
    process.exit(1);
  }

  const server = app.listen(env.PORT, () => console.log(`[api] listening on http://localhost:${env.PORT} (${env.NODE_ENV})`));

  maintenance();
  const timer = setInterval(maintenance, 60 * 60 * 1000);
  timer.unref();

  const shutdown = (sig) => {
    console.log(`[api] ${sig} received, shutting down`);
    server.close(async () => { await mongoose.disconnect(); process.exit(0); });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
}

start();
