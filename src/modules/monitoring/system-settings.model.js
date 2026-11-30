const mongoose = require('mongoose');

const systemSettingsSchema = new mongoose.Schema({
  _id: { type: String, default: 'current' },
  errorRatePercent: { type: Number, default: 5, min: 0, max: 100 },
  maxP95LatencyMs: { type: Number, default: 2000, min: 1 },
  maxMemoryMb: { type: Number, default: 1024, min: 1 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

module.exports = mongoose.model('SystemSettings', systemSettingsSchema);
