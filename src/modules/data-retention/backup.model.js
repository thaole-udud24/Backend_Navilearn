const mongoose = require('mongoose');

const backupSchema = new mongoose.Schema({
  status: { type: String, enum: ['creating', 'ready', 'failed'], default: 'creating' },
  filename: { type: String, required: true },
  checksum: { type: String, default: '' },
  iv: { type: String, required: true },
  authTag: { type: String, default: '' },
  sizeBytes: { type: Number, default: 0 },
  fileCount: { type: Number, default: 0 },
  collectionCounts: { type: Map, of: Number, default: {} },
  error: { type: String, default: '' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

backupSchema.index({ createdAt: -1 });
module.exports = mongoose.model('Backup', backupSchema);
