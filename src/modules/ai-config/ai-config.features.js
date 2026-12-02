// Every AI generation path must pass one of these codes to integrations/ai.
const FEATURE_KEYS = Object.freeze([
  'qa',
  'explain_wrong',
  'practice_question',
  'essay_feedback',
  'generate_plan',
  'generate_question',
  'generate_concept',
  'generate_template',
  'knowledge_proposal',
  'grade_essay',
  'doc_analysis',
]);

module.exports = { FEATURE_KEYS };
