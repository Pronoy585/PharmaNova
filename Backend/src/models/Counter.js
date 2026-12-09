const mongoose = require('mongoose');

const counterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
});

const Counter = mongoose.model('Counter', counterSchema);

/** Atomically returns the next number of a named sequence. */
Counter.next = async function next(name, session) {
  const doc = await Counter.findByIdAndUpdate(
    name,
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true, session: session || undefined, setDefaultsOnInsert: true }
  );
  return doc.seq;
};

module.exports = Counter;
