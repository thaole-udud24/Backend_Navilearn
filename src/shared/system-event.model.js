const mongoose = require('mongoose');

const systemEventSchema = new mongoose.Schema({
  level: { type: String, enum: ['info', 'warn', 'error'], required: true, index: true },
  method: { type: String, required: true },
  path: { type: String, required: true },
  status: { type: Number, required: true, index: true },
  durationMs: { type: Number, required: true },
  message: { type: String, default: '' },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

systemEventSchema.index({ createdAt: -1 });
module.exports = mongoose.model('SystemEvent', systemEventSchema);
