const mongoose = require('mongoose');

const chunkSchema = new mongoose.Schema({
  text: String,
  vector: [Number],
}, { _id: false });

const indexSchema = new mongoose.Schema({
  fileUrl: String,
  embeddingModel: String,
  chunks: { type: [chunkSchema], default: [] },
  summary: String,
  proposal: { type: mongoose.Schema.Types.ObjectId, ref: 'KnowledgeProposal' },
  suggestedNodes: { type: [mongoose.Schema.Types.Mixed], default: [] },
  nextAttemptAt: Date,
  claim: String,
  failed: Boolean,
  indexedAt: Date,
}, { _id: false });

module.exports = { type: indexSchema, select: false };
