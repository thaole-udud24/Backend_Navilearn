const mongoose = require('mongoose');

const deletionSchema = new mongoose.Schema({
  kind: { type: String, enum: ['document', 'subject', 'account'], required: true },
  target: { type: mongoose.Schema.Types.ObjectId, required: true },
  owner: { type: mongoose.Schema.Types.ObjectId, required: true },
  finishedAt: Date,
}, { timestamps: true });

deletionSchema.index({ kind: 1, target: 1 }, { unique: true });

module.exports = mongoose.model('LearningDeletion', deletionSchema);
