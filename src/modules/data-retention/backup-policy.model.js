const mongoose = require('mongoose');

const backupPolicySchema = new mongoose.Schema({
  _id: { type: String, default: 'current' },
  retentionDays: { type: Number, default: 30, min: 1, max: 3650 },
  systemLogRetentionDays: { type: Number, default: 30, min: 1, max: 3650 },
  automaticEnabled: { type: Boolean, default: false },
  intervalHours: { type: Number, default: 24, min: 1, max: 168 },
  lastAutomaticAt: { type: Date, default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

module.exports = mongoose.model('BackupPolicy', backupPolicySchema);
