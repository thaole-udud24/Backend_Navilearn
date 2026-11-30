const mongoose = require('mongoose');
const AssessmentItem = require('./assessment.model');

it('persists the AI-help fields used by risk detection and Mastery weighting', () => {
  const id = () => new mongoose.Types.ObjectId();
  const attempt = new AssessmentItem({ owner: id(), assessmentConfig: id(), concept: id() });

  expect(attempt.aiHelpLevel).toBe(0);
  expect(attempt.aiHelpCount).toBe(0);

  attempt.aiHelpLevel = 2;
  attempt.aiHelpCount = 3;
  expect(attempt.validateSync()).toBeUndefined();
  expect(attempt.toObject()).toMatchObject({ aiHelpLevel: 2, aiHelpCount: 3 });
});
