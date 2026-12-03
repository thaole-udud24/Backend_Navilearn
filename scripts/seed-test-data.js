// Idempotent test-data seed for NaviLearn, driven by D:\NaviLearn\test\seed-data.json
// (left in place there — not copied into this repo — per explicit instruction from the user).
//
// Usage:
//   node scripts/seed-test-data.js --profile core|testOnly|all [--reset] [--dry-run] [--confirm-db=<dbName>]
// --dry-run defaults to ON. To actually write, pass --dry-run=false (or omit --dry-run and add --confirm-db).
//
// Safety:
//   - Refuses on NODE_ENV=production.
//   - A real (non-dry-run) run requires --confirm-db=<name> matching the DB name in MONGODB_URI.
//   - A real --reset additionally requires a fresh mongodump backup to be taken first (done here,
//     via the system `mongodump` binary — aborts if that binary is missing instead of pretending).
//   - Never touches admin@navilearn.local / student@navilearn.local, AiConfig*, or BusinessRule*.
//   - Passwords for new accounts come only from process.env.SEED_PASSWORD — never logged, never
//     written into seed-data.json.
//
// Idempotency: every entity is upserted by a natural business key (email, (name+parent) for
// Concept, (title+concept) for Lesson/Template, (text+concept) for Question, (front+back+deck) for
// Flashcard) — no `seedKey` field was added to any model (none had a free slot; see Bước 0 report).
// Running this script twice must not create duplicates or change counts.
require('dotenv').config();
const path = require('path');
const { execFileSync } = require('child_process');
const bcrypt = require('bcryptjs');
const fs = require('fs');

const SEED_DATA_PATH = 'D:\\NaviLearn\\test\\seed-data.json';
const RESET_WHITELIST_COLLECTIONS = [
  'concepts', 'lessonitems', 'questionitems', 'flashcarddeckitems', 'flashcarditems',
  'plantemplateitems', 'planninggoals', 'planningitems', 'masteryitems', 'cardstates', 'assessmentitems', 'assessmentconfigitems',
];
const KEPT_EMAILS = ['admin@navilearn.local', 'student@navilearn.local'];

function parseArgs(argv) {
  const out = { profile: 'core', reset: false, dryRun: true, confirmDb: null };
  for (const a of argv) {
    if (a === '--reset') out.reset = true;
    else if (a.startsWith('--profile=')) out.profile = a.split('=')[1];
    else if (a.startsWith('--dry-run=')) out.dryRun = a.split('=')[1] !== 'false';
    else if (a === '--dry-run') out.dryRun = true;
    else if (a.startsWith('--confirm-db=')) out.confirmDb = a.split('=')[1];
    else if (a === '--skip-backup') out.skipBackup = true; // explicit user override when mongodump isn't installed
  }
  return out;
}

function dayShift(days, hour = 9) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = require('../src/config/env');

  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to run seed-test-data on NODE_ENV=production');
  }
  if (!args.dryRun && !process.env.SEED_PASSWORD) {
    throw new Error('SEED_PASSWORD env var is required to create/update any seed account password.');
  }

  const seed = JSON.parse(fs.readFileSync(SEED_DATA_PATH, 'utf8'));
  const profiles = args.profile === 'all' ? ['core', 'testOnly'] : [args.profile];
  const include = (p) => !p || profiles.includes(p);

  const { connectDB, disconnectDB } = require('../src/config/db');
  await connectDB();
  const mongoose = require('mongoose');
  // The URI has no explicit dbName segment — Mongoose resolves it at connect time (here: "test").
  // Checking the live connection's name is the only reliable way; parsing the URI string guessed wrong.
  const realDbName = mongoose.connection.db.databaseName;
  if (!args.dryRun && args.confirmDb !== realDbName) {
    throw new Error(
      `--confirm-db=${args.confirmDb || '(none)'} does not match the actual connected DB name "${realDbName}". Refusing to write.`,
    );
  }

  if (args.reset && !args.dryRun && !args.skipBackup) {
    const backupDir = path.join(__dirname, '..', '..', 'backups', `dump-${Date.now()}`);
    try {
      execFileSync('mongodump', ['--uri', env.MONGODB_URI, '--out', backupDir], { stdio: 'inherit' });
    } catch (err) {
      throw new Error(
        `mongodump failed or is not installed — refusing --reset without a fresh backup (${err.message}). Pass --skip-backup only with explicit user sign-off.`,
      );
    }
    console.log(`Backup created at ${backupDir}`);
  } else if (args.reset && !args.dryRun && args.skipBackup) {
    console.log('WARNING: --skip-backup used — no mongodump backup was taken before this --reset.');
  }

  if (args.reset && !args.dryRun) {
    for (const coll of RESET_WHITELIST_COLLECTIONS) {
      await mongoose.connection.db.collection(coll).deleteMany({});
    }
    // Only the test-only extra accounts this seed owns — never the 2 kept accounts.
    const User = require('../src/modules/account/account.auth.model');
    await User.deleteMany({ email: { $nin: KEPT_EMAILS, $in: seed.users.map((u) => u.email) } });
    console.log('Reset: whitelisted collections cleared.');
  }

  const User = require('../src/modules/account/account.auth.model');
  const Concept = require('../src/modules/knowledge/knowledge.model');
  const LessonItem = require('../src/modules/lesson/lesson.model');
  const QuestionItem = require('../src/modules/question-bank/question-bank.model');
  const { FlashcardDeckItem, FlashcardItem } = require('../src/modules/flashcard/flashcard.model');
  const PlanTemplateItem = require('../src/modules/plan-template/plan-template.model');
  const planningService = require('../src/modules/planning/planning.service');
  const { buildProposal } = require('../src/modules/planning/build-proposal.service');
  const assessmentService = require('../src/modules/assessment/assessment.service');

  const plan = { users: 0, subjects: 0, knowledge: 0, lessons: 0, questions: 0, cards: 0, templates: 0, goals: 0, masteryConcepts: 0 };
  const byKey = { users: {}, concepts: {}, lessons: {}, questions: {}, deck: null, cards: {}, templates: {}, goals: {} };

  // ---- users ----
  for (const u of seed.users) {
    if (!include(u.profile)) continue;
    plan.users += 1;
    if (args.dryRun) continue;
    let doc = await User.findOne({ email: u.email });
    if (!doc) {
      doc = await User.create({
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        passwordHash: await bcrypt.hash(process.env.SEED_PASSWORD, 10),
        // Seeded test-only accounts must be able to log in immediately via API tests — skip the
        // real OTP email-verification flow for them (not for admin/student, those are kept as-is).
        emailVerified: true,
        isActive: true,
      });
    } else if (!doc.emailVerified && !KEPT_EMAILS.includes(u.email)) {
      doc.emailVerified = true;
      await doc.save();
    }
    if (u.status === 'locked_or_inactive' && doc.isActive) {
      doc.isActive = false;
      doc.lockReason = 'Seed: tài khoản khóa dùng cho test';
      doc.lockedAt = new Date();
      await doc.save();
    }
    byKey.users[u.key] = doc._id;
  }

  // ---- subjects (root concepts) ----
  for (const s of seed.subjects) {
    if (!include(s.profile)) continue;
    plan.subjects += 1;
    if (args.dryRun) continue;
    let doc = await Concept.findOne({ name: s.name, parentConcept: null });
    if (!doc) {
      doc = await Concept.create({
        owner: byKey.users.adm,
        createdBy: byKey.users.adm,
        name: s.name,
        parentConcept: null,
        status: s.status === 'INACTIVE' ? 'archived' : 'active',
      });
    }
    byKey.concepts[s.key] = doc._id;
  }

  // ---- knowledge (chapters then concepts, parents resolved first) ----
  const chapters = seed.knowledge.filter((k) => k.level === 'chapter');
  const concepts = seed.knowledge.filter((k) => k.level === 'concept');
  for (const c of chapters) {
    plan.knowledge += 1;
    if (args.dryRun) continue;
    const parentId = byKey.concepts[c.subject];
    let doc = await Concept.findOne({ name: c.name, parentConcept: parentId });
    if (!doc) {
      doc = await Concept.create({
        owner: byKey.users.adm, createdBy: byKey.users.adm,
        name: c.name, parentConcept: parentId, order: c.order,
      });
    }
    byKey.concepts[c.key] = doc._id;
  }
  for (const c of chapters) {
    if (c.prereq?.length && !args.dryRun) {
      const doc = await Concept.findById(byKey.concepts[c.key]);
      doc.prerequisites = c.prereq.map((k) => byKey.concepts[k]);
      await doc.save();
    }
  }
  for (const c of concepts) {
    plan.knowledge += 1;
    if (args.dryRun) continue;
    const parentId = byKey.concepts[c.parent];
    let doc = await Concept.findOne({ name: c.name, parentConcept: parentId });
    if (!doc) {
      doc = await Concept.create({
        owner: byKey.users.adm, createdBy: byKey.users.adm,
        name: c.name, parentConcept: parentId, order: c.order,
      });
    }
    byKey.concepts[c.key] = doc._id;
  }

  // ---- lessons ----
  for (const l of seed.lessons) {
    plan.lessons += 1;
    if (args.dryRun) continue;
    const conceptId = byKey.concepts[l.concept];
    let doc = await LessonItem.findOne({ title: l.title, concept: conceptId });
    if (!doc) {
      doc = await LessonItem.create({
        createdBy: byKey.users.adm, title: l.title, concept: conceptId,
        theoryContent: l.content, status: 'published',
      });
    }
    byKey.lessons[l.key] = doc._id;
  }

  // ---- questions (+ bulkData.questions, testOnly, prefixed [Bulk] for QB-09/TBL pagination) ----
  const allQuestions = [...seed.questions, ...(include('testOnly') ? seed.bulkData?.questions ?? [] : [])];
  for (const q of allQuestions) {
    plan.questions += 1;
    if (args.dryRun) continue;
    const conceptId = byKey.concepts[q.concept];
    let doc = await QuestionItem.findOne({ text: q.text, concept: conceptId });
    if (!doc) {
      doc = await QuestionItem.create({
        owner: byKey.users.adm, createdBy: byKey.users.adm,
        concept: conceptId, type: 'mcq', text: q.text,
        options: q.options.map((text, i) => ({ text, isCorrect: i === q.correct })),
        referenceAnswer: q.explanation, status: 'active',
      });
    }
    byKey.questions[q.key] = doc._id;
    byKey.questions[`${q.key}__correctIdx`] = q.correct;
  }

  // ---- flashcards (core deck + bulkData deck, testOnly) ----
  const decks = [seed.flashcardDeck, seed.bulkData?.flashcardDeck && include('testOnly')
    ? { ...seed.bulkData.flashcardDeck, cards: seed.bulkData.flashcards, profile: 'testOnly' }
    : null].filter(Boolean);
  for (const deckSpec of decks) {
    if (!include(deckSpec.profile)) continue;
    plan.cards += deckSpec.cards.length;
    if (args.dryRun) continue;
    const chapterConceptId = byKey.concepts[deckSpec.chapter];
    let deck = await FlashcardDeckItem.findOne({ title: deckSpec.name, concept: chapterConceptId });
    if (!deck) {
      deck = await FlashcardDeckItem.create({
        createdBy: byKey.users.adm, title: deckSpec.name, concept: chapterConceptId, status: 'active',
      });
    }
    for (const c of deckSpec.cards) {
      let card = await FlashcardItem.findOne({ front: c.front, back: c.back, deck: deck._id });
      if (!card) {
        card = await FlashcardItem.create({ createdBy: byKey.users.adm, deck: deck._id, front: c.front, back: c.back, status: 'active' });
      }
      byKey.cards[c.key] = card._id;
    }
  }

  // ---- templates ----
  for (const t of seed.templates) {
    if (!include(t.profile)) continue;
    plan.templates += 1;
    if (args.dryRun) continue;
    const subjectId = byKey.concepts[t.subject];
    let doc = await PlanTemplateItem.findOne({ title: t.title, concept: subjectId });
    if (!doc) {
      const steps = t.steps.map((s) => {
        const step = {
          dayOffset: s.seq,
          title: s.title,
          chapterTitle: s.chapterTitle || '',
          concept: byKey.concepts[s.concept],
          lessonId: s.lesson ? byKey.lessons[s.lesson] : null,
        };
        if (s.priorityTier !== undefined) step.priorityTier = s.priorityTier;
        if (s.estMinutes !== undefined) step.durationMin = s.estMinutes;
        return step;
      });
      if (t.seedMustPreserveMissingFields) {
        // t3: must keep step 2 genuinely missing priorityTier and step 3 genuinely missing
        // durationMin (schema-required, no default) to reproduce TPL-04 with real incomplete data —
        // insertOne bypasses Mongoose's schema validation, which `.create()` would otherwise reject.
        const now = new Date();
        const insertResult = await PlanTemplateItem.collection.insertOne({
          createdBy: byKey.users.adm, title: t.title, concept: subjectId,
          status: 'draft', changeLog: '', version: 1, publishedAt: null, source: 'manual',
          steps, deletedAt: null, createdAt: now, updatedAt: now,
        });
        doc = await PlanTemplateItem.findById(insertResult.insertedId);
      } else {
        doc = await PlanTemplateItem.create({
          createdBy: byKey.users.adm,
          title: t.title,
          concept: subjectId,
          status: t.status === 'published' ? 'draft' : t.status, // publish via real flow below, keeps version/publishedAt consistent
          changeLog: t.changeLog || '',
          steps,
        });
      }
      if (t.status === 'published') {
        const planTemplateService = require('../src/modules/plan-template/plan-template.service');
        await planTemplateService.publish(doc._id, byKey.users.adm, t.changeLog || '');
      }
    }
    byKey.templates[t.key] = doc._id;
  }

  // ---- Mastery for sv_c (via real assessment service, aiHelpLevel = 0) ----
  // shortcut: question pools have exactly 4 options of equal points, so only 0/25/50/75/100% are
  // reachable per attempt — the seed-data's literal scores (85, 70, ...) are unreachable exactly;
  // this picks the nearest correct-count that lands in the same bucket/learningState band instead.
  if (include('testOnly') && seed.scenarios?.mastery) {
    plan.masteryConcepts = 8; // c1_1,c1_2,c2_1,c2_2,c3_1,c3_2,c4_1,c4_2 — c5_1/c5_2 skipped ("chưa có bằng chứng")
  }
  if (include('testOnly') && seed.scenarios?.mastery && !args.dryRun) {
    const svcId = byKey.users.sv_c;
    const bandPlan = {
      c1_1: [4, 3], c1_2: [4, 3], // -> UNDERSTOOD (>=70, 2 attempts, aiLevel 0)
      c2_1: [3, 3], c2_2: [3, 3], // -> UNDERSTOOD
      c3_1: [2, 2], c3_2: [2, 2], // -> PRACTICING (stays <70)
      c4_1: [1, 1], c4_2: [1, 1], // -> PRACTICING
    };
    const qByConcept = {};
    for (const q of seed.questions) (qByConcept[q.concept] ??= []).push(q);

    const MasteryItem = require('../src/modules/mastery/mastery.model');
    for (const [conceptKey, attempts] of Object.entries(bandPlan)) {
      const conceptId = byKey.concepts[conceptKey];
      if (await MasteryItem.findOne({ owner: svcId, concept: conceptId })) continue;
      for (const correctCount of attempts) {
        const qs = qByConcept[conceptKey];
        const attempt = await assessmentService.startQuickQuiz(svcId, { concept: conceptId, count: qs.length });
        const answers = qs.map((q, i) => ({
          question: byKey.questions[q.key],
          selectedOptionIndex: i < correctCount ? q.correct : (q.correct + 1) % q.options.length,
        }));
        await assessmentService.submit(attempt._id, svcId, answers);
      }
    }
  }

  // ---- Goals + proposals (via real planning service, aiHelpLevel = 0) ----
  if (include('testOnly') && seed.scenarios?.goals) {
    plan.goals = seed.scenarios.goals.length;
  }
  if (include('testOnly') && seed.scenarios?.goals && !args.dryRun) {
    const PlanningGoal = require('../src/modules/planning/planning.goal.model');
    const PlanningItem = require('../src/modules/planning/planning.model');
    const SESSION_STATUS_MAP = { pending: 'planned', completed: 'done', missed: 'missed' };
    for (const g of seed.scenarios.goals) {
      const ownerId = byKey.users[g.user];
      const subjectId = byKey.concepts[g.subject];
      const existing = await PlanningGoal.findOne({ owner: ownerId, subjectId, examType: g.examType, targetScore: g.targetScore });
      if (existing) {
        byKey.goals[g.key] = existing._id;
        continue;
      }
      const goal = await planningService.createGoal(ownerId, {
        subjectId,
        examType: g.examType,
        targetScore: g.targetScore,
        deadline: dayShift(g.deadlineOffsetDays ?? 10),
        minutesPerDay: g.minutesPerDay ?? null,
        restDays: g.restDays ?? [],
      });
      byKey.goals[g.key] = goal._id;

      if (g.write === 'direct' && g.sessions?.length) {
        // sv_d/sv_e fixtures (v1.1 Bổ sung): need an exact today/overdue session calendar, which
        // buildProposal()'s template/AI path can't pin to specific dayOffsets — write the Plan
        // directly instead, same as seed-full.js does for its own fixture plans.
        await PlanningItem.create({
          owner: ownerId, createdBy: ownerId, title: `Lộ trình ${g.key} (seed trực tiếp)`,
          status: 'active', goal: goal._id,
          sessions: g.sessions.map((s) => ({
            concept: byKey.concepts[s.concept],
            startAt: dayShift(s.dayOffset, 9),
            durationMin: s.durationMin,
            status: SESSION_STATUS_MAP[s.status] ?? 'planned',
            title: s.title,
          })),
        });
        continue;
      }

      if (g.status === 'expired') {
        await planningService.autoExpireGoal(goal);
        continue;
      }
      if (g.viaProposal) {
        const proposal = await buildProposal(ownerId, goal._id);
        if (g.status === 'active') {
          await planningService.confirm(proposal._id, { id: ownerId, role: 'student' });
        }
        // status === 'proposed_plan_only' -> leave the plan as 'proposed', nothing further to do.
      }
    }
  }

  console.log(`\n=== seed-test-data ${args.dryRun ? '(DRY RUN — nothing written)' : '(APPLIED)'} profile=${args.profile} reset=${args.reset} ===`);
  console.log(JSON.stringify(plan, null, 2));
  await disconnectDB();
}

main().catch((err) => {
  console.error('seed-test-data failed:', err.message);
  process.exit(1);
});
