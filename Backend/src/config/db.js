const mongoose = require('mongoose');
const env = require('./env');

mongoose.set('strictQuery', true);
// Indexes are created explicitly after startup data migrations. This prevents
// Mongoose from racing index creation against legacy-data repair.
mongoose.set('autoIndex', false);

async function connectDB(uri = env.MONGODB_URI) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  return mongoose.connection;
}

async function disconnectDB() {
  await mongoose.disconnect();
}

module.exports = { connectDB, disconnectDB };
