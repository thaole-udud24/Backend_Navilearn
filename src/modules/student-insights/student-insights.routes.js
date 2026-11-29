const express = require('express');
const { z } = require('zod');
const authenticate = require('../../middlewares/authenticate');
const authorize = require('../../middlewares/authorize');
const validate = require('../../middlewares/validate');
const asyncHandler = require('../../utils/asyncHandler');
const { ok } = require('../../utils/response');
const { ROLES } = require('../../shared/roles');
const { resolveSubjectConceptIds } = require('../../shared/subjectFilter');
const AssessmentItem = require('../assessment/assessment.model');
const MasteryItem = require('../mastery/mastery.model');

const router = express.Router();
const querySchema = z.object({ subjectId: z.string().regex(/^[a-f\d]{24}$/i).optional() });

router.use(authenticate, authorize(ROLES.STUDENT));

router.get(
  '/study-time',
  validate(querySchema, 'query'),
  asyncHandler(async (req, res) => {
    const conceptIds = await resolveSubjectConceptIds(req.query.subjectId, req.user);
    const from = new Date();
    from.setUTCDate(from.getUTCDate() - 29);
    from.setUTCHours(0, 0, 0, 0);

    const filter = {
      owner: req.user.id,
      status: 'submitted',
      submittedAt: { $gte: from },
    };
    if (conceptIds) filter.concept = { $in: conceptIds };

    const attempts = await AssessmentItem.find(filter)
      .select('startedAt submittedAt')
      .lean();

    const byDay = new Map();
    for (const attempt of attempts) {
      if (!attempt.startedAt || !attempt.submittedAt) continue;
      const duration = Math.max(
        0,
        Math.round(
          (new Date(attempt.submittedAt) - new Date(attempt.startedAt)) / 60000,
        ),
      );
      if (!Number.isFinite(duration)) continue;

      const day = new Date(attempt.submittedAt).toISOString().slice(0, 10);
      byDay.set(day, (byDay.get(day) || 0) + duration);
    }

    const days = Array.from({ length: 30 }, (_, index) => {
      const date = new Date(from);
      date.setUTCDate(from.getUTCDate() + index);
      const day = date.toISOString().slice(0, 10);
      return { day, minutes: byDay.get(day) || 0 };
    });

    return ok(res, {
      periodDays: 30,
      totalMinutes: days.reduce((sum, day) => sum + day.minutes, 0),
      submittedAttempts: attempts.length,
      days,
    });
  }),
);

router.get(
  '/subject-progress',
  validate(querySchema, 'query'),
  asyncHandler(async (req, res) => {
    const conceptIds = await resolveSubjectConceptIds(req.query.subjectId, req.user);
    const filter = { owner: req.user.id, attemptsCount: { $gt: 0 } };
    if (conceptIds) filter.concept = { $in: conceptIds };

    const records = await MasteryItem.find(filter)
      .select('concept score level attemptsCount')
      .populate('concept', 'name')
      .lean();

    const concepts = records
      .filter((record) => record.concept)
      .map((record) => ({
        id: String(record.concept._id),
        name: record.concept.name,
        score: record.score,
        level: record.level,
        attemptsCount: record.attemptsCount,
      }))
      .sort((a, b) => a.score - b.score);

    return ok(res, {
      assessedCount: concepts.length,
      averageScore: concepts.length
        ? Math.round(
            concepts.reduce((sum, item) => sum + item.score, 0) / concepts.length,
          )
        : 0,
      concepts,
    });
  }),
);

module.exports = router;
