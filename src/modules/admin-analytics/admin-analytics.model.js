const mongoose = require('mongoose');
const softDeletePlugin = require('../../plugins/softDelete.plugin');

const savedReportSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 200 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  filters: { from: String, to: String, subjectId: { type: mongoose.Schema.Types.ObjectId, default: null } },
  snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
}, { timestamps: true });

savedReportSchema.plugin(softDeletePlugin);
savedReportSchema.index({ createdAt: -1 });

module.exports = mongoose.model('AdminAnalyticsReport', savedReportSchema);
