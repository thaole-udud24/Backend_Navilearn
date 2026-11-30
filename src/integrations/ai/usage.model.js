const mongoose = require('mongoose');

const usageSchema = new mongoose.Schema({
  feature: String,
  model: String,
  success: Boolean,
  inputTokens: Number,
  outputTokens: Number,
  estimatedCostUsd: Number,
}, { timestamps: { createdAt: true, updatedAt: false } });

usageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 120 * 86400 });

module.exports = mongoose.model('AiUsage', usageSchema);
