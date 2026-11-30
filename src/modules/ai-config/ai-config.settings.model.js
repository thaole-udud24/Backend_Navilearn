const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'current' },
    model: { type: String, required: true, trim: true },
    maxPromptChars: { type: Number, default: null, min: 100 },
    maxOutputTokensPerRequest: { type: Number, default: null, min: 1 },
    features: { type: Map, of: Boolean, default: {} },
    createdBy: { type: String, default: null },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true },
);

module.exports = mongoose.model('AiServiceSettings', settingsSchema);
