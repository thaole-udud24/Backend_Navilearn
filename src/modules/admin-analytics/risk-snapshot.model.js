const mongoose = require('mongoose');

// Aggregate daily counts only: no student's warning details or identity are stored.
const riskSnapshotSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  day: { type: String, required: true, index: true },
  scannedStudents: { type: Number, required: true },
  failedStudents: { type: Number, required: true },
  atRiskStudents: { type: Number, required: true },
  byType: { type: Map, of: Number, default: {} },
  completedAt: { type: Date, required: true },
}, { timestamps: true });

riskSnapshotSchema.index({ completedAt: 1 }, { expireAfterSeconds: 400 * 86400 });

module.exports = mongoose.model('AdminRiskSnapshot', riskSnapshotSchema);
