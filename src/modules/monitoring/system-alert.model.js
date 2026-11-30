const mongoose = require('mongoose');

const systemAlertSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true },
  level: { type: String, enum: ['warning', 'critical'], required: true },
  message: { type: String, required: true },
  value: { type: Number, required: true },
  threshold: { type: Number, required: true },
  active: { type: Boolean, default: true },
  acknowledgedAt: { type: Date, default: null },
  acknowledgedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

module.exports = mongoose.model('SystemAlert', systemAlertSchema);
