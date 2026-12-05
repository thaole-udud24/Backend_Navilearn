const fs = require('node:fs/promises');
const path = require('node:path');
const mongoose = require('mongoose');
const env = require('../../config/env');
const logger = require('../../config/logger');
const Deletion = require('./learning-deletion.model');
const StudentSubject = require('../student-subject/student-subject.model');
const StudentDocument = require('../student-document/student-document.model');
const PersonalConcept = require('../knowledge/knowledge.personal.model');
const Proposal = require('../knowledge/knowledge.proposal.model');
const ConceptNote = require('../knowledge/knowledge.note.model');
const Concept = require('../knowledge/knowledge.model');
const Plan = require('../planning/planning.model');
const Goal = require('../planning/planning.goal.model');
const AiAssist = require('../ai-assist/ai-assist.model');
const User = require('../account/account.auth.model');
const { stageAccountDeletion } = require('../account/account.admin.guard');
const OWNER_PATHS = ['owner', 'user', 'student'];

const collection = (db, model) => db.collection(model.collection.name);

async function unlinkUpload(root, folder, url) {
  const prefix = `/uploads/${folder}/`;
  const name = url?.startsWith(prefix) ? url.slice(prefix.length) : '';
  if (!name || /[\\/:]/.test(name) || name === '.' || name === '..') return;
  await fs.unlink(path.resolve(root, folder, name)).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function purgeDocuments(db, root, filter) {
  const docs = collection(db, StudentDocument);
  for await (const candidate of docs.find(filter, { projection: { owner: 1 } })) {
    // A replacement either commits before this update and is included below, or sees an inactive row.
    const doc = await docs.findOneAndUpdate(
      { ...filter, _id: candidate._id, owner: candidate.owner },
      { $set: { status: 'removed' } },
      { returnDocument: 'before', projection: { owner: 1, fileUrl: 1, versions: 1 } },
    );
    if (!doc) continue;
    const urls = [doc.fileUrl, ...(doc.versions ?? []).map((version) => version.fileUrl)];
    await Promise.all(urls.map((url) => unlinkUpload(root, 'student-documents', url)));
    await Promise.all([
      collection(db, Goal).updateMany({ owner: doc.owner, documentIds: doc._id }, { $pull: { documentIds: doc._id } }),
      collection(db, Proposal).deleteMany({ owner: doc.owner, sourceDocument: doc._id }),
      collection(db, AiAssist).deleteMany({ owner: doc.owner, sources: { $elemMatch: { documentId: doc._id, type: 'personal' } } }),
    ]);
    await docs.deleteOne({ _id: doc._id, owner: doc.owner });
  }
}

async function descendants(db, root) {
  if (!root) return [];
  const ids = [root];
  const seen = new Set([String(root)]);
  let parents = [root];
  while (parents.length) {
    const rows = await collection(db, Concept).find({ parentConcept: { $in: parents } }, { projection: { _id: 1 } }).toArray();
    parents = rows.map((row) => row._id).filter((id) => !seen.has(String(id)));
    for (const id of parents) seen.add(String(id));
    ids.push(...parents);
  }
  return ids;
}

function ownedModels() {
  return Object.values(mongoose.models).flatMap((model) => {
    const paths = OWNER_PATHS.filter((field) => model.schema.path(field)?.options.ref === 'User');
    return model !== User && paths.length ? [{ model, paths }] : [];
  });
}

async function purgeSubject(db, root, { target, owner }) {
  const subjects = collection(db, StudentSubject);
  const subject = await subjects.findOne({ _id: target, owner });
  if (!subject) return purgeDocuments(db, root, { owner, studentSubject: target });
  // Legacy duplicate enrollments share catalog-level learning data. Keep it for the surviving entry.
  const sibling = subject.concept && await subjects.findOne({
    _id: { $ne: target }, owner, concept: subject.concept, deletedAt: null,
  }, { projection: { _id: 1 } });
  const concepts = sibling ? [] : await descendants(db, subject.concept);
  const docLinks = [{ studentSubject: target }];
  if (concepts.length) docLinks.push({ studentSubject: null, concept: { $in: concepts } });
  await purgeDocuments(db, root, { owner, $or: docLinks });

  const personal = collection(db, PersonalConcept);
  const nodes = await personal.distinct('_id', { owner, studentSubject: target });
  await collection(db, ConceptNote).deleteMany({ owner, personalConcept: { $in: nodes } });
  await personal.deleteMany({ owner, studentSubject: target });
  await collection(db, Proposal).deleteMany({ owner, studentSubject: target });

  if (concepts.length) {
    const affected = { concept: { $in: concepts } };
    const goals = collection(db, Goal);
    const goalIds = await goals.distinct('_id', { owner, $or: [affected, { subjectId: { $in: concepts } }] });
    const plans = collection(db, Plan);
    await plans.deleteMany({ owner, goal: { $in: goalIds } });
    await plans.deleteMany({
      owner,
      goal: null,
      'sessions.concept': { $in: concepts },
      sessions: { $not: { $elemMatch: { concept: { $nin: concepts } } } },
    });
    await plans.updateMany({ owner, 'sessions.concept': { $in: concepts } }, { $pull: { sessions: affected } });
    await goals.deleteMany({ owner, _id: { $in: goalIds } });
    await Promise.all(ownedModels().filter(({ model }) => model !== Goal && model.schema.path('concept')?.options.ref === 'Concept')
      .map(({ model, paths }) => collection(db, model).deleteMany({
        ...affected, $or: paths.map((field) => ({ [field]: owner })),
      })));
  }
  await subjects.deleteOne({ _id: target, owner });
}

async function purgeAccount(db, root, { owner }, { requireUser = false } = {}) {
  const users = collection(db, User);
  const user = await users.findOne({ _id: owner }, {
    projection: { avatarUrl: 1, role: 1 },
    ...(requireUser ? { readPreference: 'primary' } : {}),
  });
  // Another live purge may already have removed the row. Never infer its prior role in that case.
  if (!user && requireUser) return;
  await unlinkUpload(root, 'avatars', user?.avatarUrl);
  const models = ownedModels();
  if (user?.role === 'admin') {
    await Promise.all(models.filter(({ paths }) => paths.includes('user'))
      .map(({ model }) => collection(db, model).deleteMany({ user: owner })));
  } else {
    await purgeDocuments(db, root, { owner });
    await Promise.all(models.filter(({ model }) => model !== StudentDocument)
      .map(({ model, paths }) => collection(db, model).deleteMany({ $or: paths.map((field) => ({ [field]: owner })) })));
  }
  await users.deleteOne({ _id: owner });
}

async function applyDeletion(db, root, receipt) {
  if (receipt.kind === 'document') return purgeDocuments(db, root, { _id: receipt.target, owner: receipt.owner });
  if (receipt.kind === 'subject') return purgeSubject(db, root, receipt);
  return purgeAccount(db, root, receipt);
}

async function execute(receipt) {
  const db = mongoose.connection.db;
  if (receipt.kind === 'account') {
    // A receipt created before pending deletion was introduced still needs the live admin guard.
    await stageAccountDeletion(await User.findById(receipt.owner).read('primary'));
    await purgeAccount(db, env.STORAGE_UPLOAD_DIR, receipt, { requireUser: true });
  } else {
    await applyDeletion(db, env.STORAGE_UPLOAD_DIR, receipt);
  }
  await Deletion.updateOne({ _id: receipt._id }, { $set: { finishedAt: new Date() } });
  logger.info({ kind: receipt.kind, target: receipt.target }, 'Permanent learning data deletion finished');
}

async function deletePermanently(kind, target, owner) {
  const key = { kind, target, owner };
  let receipt;
  try {
    receipt = await Deletion.findOneAndUpdate(key, { $setOnInsert: key }, { upsert: true, new: true });
  } catch (error) {
    if (kind !== 'account' || error?.code !== 11000) throw error;
    // Recovery and the original request may both try to create the same account receipt.
    receipt = await Deletion.findOne(key).read('primary');
    if (!receipt) throw error;
  }
  if (!receipt.finishedAt) await execute(receipt);
}

function hasSubjectDeletion(owner, target) {
  return Deletion.exists({ kind: 'subject', owner, target });
}

async function replayDeletions(db, root) {
  for await (const receipt of Deletion.find().sort({ createdAt: 1 }).lean().cursor()) {
    await applyDeletion(db, root, receipt);
    await collection(db, Deletion).updateOne({ _id: receipt._id }, { $setOnInsert: receipt }, { upsert: true });
  }
}

function startDeletionRecovery() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      for await (const receipt of Deletion.find({ finishedAt: null }).lean().cursor()) {
        try { await execute(receipt); }
        catch (error) { logger.error({ error, receiptId: receipt._id }, 'Permanent deletion will be retried'); }
      }
      // A process can stop between marking an account unavailable and creating its removal receipt.
      for await (const user of User.find({ pendingDeletionAt: { $type: 'date' } }).read('primary').select('_id').lean().cursor()) {
        try { await deletePermanently('account', user._id, user._id); }
        catch (error) { logger.error({ error, userId: user._id }, 'Pending account deletion will be retried'); }
      }
    } catch (error) {
      logger.error({ error }, 'Permanent deletion recovery failed');
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(run, 60_000);
  return () => clearInterval(timer);
}

module.exports = { deletePermanently, hasSubjectDeletion, replayDeletions, startDeletionRecovery };
