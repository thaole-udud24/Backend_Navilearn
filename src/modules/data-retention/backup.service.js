const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const mongoose = require('mongoose');
const env = require('../../config/env');
const ApiError = require('../../utils/ApiError');
const { record } = require('../../shared/audit-log');
const Backup = require('./backup.model');
const BackupPolicy = require('./backup-policy.model');
const SystemEvent = require('../../shared/system-event.model');
const User = require('../account/account.auth.model');
const StudentSubject = require('../student-subject/student-subject.model');
const Concept = require('../knowledge/knowledge.model');
const Assessment = require('../assessment/assessment.model');
const Planning = require('../planning/planning.model');
const Mastery = require('../mastery/mastery.model');
const { replayDeletions } = require('./learning-deletion.service');

const EJSON = mongoose.mongo.BSON.EJSON;
const BACKUP_DIR = path.resolve(env.STORAGE_UPLOAD_DIR, 'backups');
const UPLOAD_DIR = path.resolve(env.STORAGE_UPLOAD_DIR);
const MAX_RESTORE_BYTES = 100 * 1024 * 1024;

function encryptionKey() {
  if (!env.BACKUP_ENCRYPTION_KEY) {
    throw new ApiError(503, 'Chưa cấu hình khóa mã hóa sao lưu, vui lòng liên hệ quản trị hệ thống', 'BACKUP_KEY_MISSING');
  }
  return Buffer.from(env.BACKUP_ENCRYPTION_KEY, 'hex');
}

function backupPath(backup) {
  if (!/^[a-f0-9]{24}\.bin$/.test(backup.filename)) throw ApiError.badRequest('Invalid backup file');
  return path.join(BACKUP_DIR, backup.filename);
}

async function getPolicy() {
  const policy = await BackupPolicy.findById('current').lean();
  return {
    retentionDays: policy?.retentionDays ?? 30,
    systemLogRetentionDays: policy?.systemLogRetentionDays ?? 30,
    automaticEnabled: policy?.automaticEnabled ?? false,
    intervalHours: policy?.intervalHours ?? 24,
    lastAutomaticAt: policy?.lastAutomaticAt ?? null,
    updatedAt: policy?.updatedAt ?? null,
  };
}

async function updatePolicy(actorId, input, ip) {
  const before = await getPolicy();
  await BackupPolicy.findByIdAndUpdate('current', { $set: { ...input, updatedBy: actorId } },
    { upsert: true, runValidators: true });
  await record({ actorId, action: 'data.policy.update', targetType: 'backup_policy', targetId: 'current', meta: { before, after: input }, ip });
  return getPolicy();
}

async function listBackups(query) {
  const [items, total] = await Promise.all([
    Backup.find().sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit)
      .populate('createdBy', 'email fullName').lean(),
    Backup.countDocuments(),
  ]);
  return { items, meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) } };
}

async function checksumFile(filename) {
  const data = await fs.readFile(filename);
  return crypto.createHash('sha256').update(data).digest('hex');
}

async function* uploadFiles(directory = UPLOAD_DIR, relative = '') {
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!relative && (entry.name === 'backups' || entry.name === 'restored')) continue;
    if (entry.isSymbolicLink()) continue;
    const childRelative = path.posix.join(relative, entry.name);
    const childAbsolute = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* uploadFiles(childAbsolute, childRelative);
    else if (entry.isFile()) yield { relative: childRelative, absolute: childAbsolute };
  }
}

function restoredUploadDir(backup) {
  return path.join(UPLOAD_DIR, 'restored', String(backup._id));
}

function safeRestoredFile(directory, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.split('/').some((part) => part === '..' || !part)) {
    throw ApiError.badRequest('Invalid upload path in backup');
  }
  const filename = path.resolve(directory, ...relative.split('/'));
  if (!filename.startsWith(`${directory}${path.sep}`)) throw ApiError.badRequest('Invalid upload path in backup');
  return filename;
}

async function createBackup(actorId = null, ip = '', automatic = false) {
  const key = encryptionKey();
  const policy = await getPolicy();
  const iv = crypto.randomBytes(12);
  const backup = await Backup.create({
    filename: `${new mongoose.Types.ObjectId().toString()}.bin`, iv: iv.toString('hex'),
    createdBy: actorId, expiresAt: new Date(Date.now() + policy.retentionDays * 86400000),
  });
  const filename = backupPath(backup);
  try {
    await fs.mkdir(BACKUP_DIR, { recursive: true });
    const collectionNames = (await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray())
      .map((item) => item.name).filter((name) => !name.startsWith('system.') && name !== 'backups');
    const counts = {};
    let fileCount = 0;
    const records = async function* backupRecords() {
      for (const name of collectionNames) {
        counts[name] = 0;
        const indexes = await mongoose.connection.db.collection(name).listIndexes().toArray();
        yield `${EJSON.stringify({ collection: name, kind: 'indexes', indexes }, { relaxed: false })}\n`;
        const cursor = mongoose.connection.db.collection(name).find({});
        for await (const doc of cursor) {
          counts[name] += 1;
          yield `${EJSON.stringify({ collection: name, kind: 'document', document: doc }, { relaxed: false })}\n`;
        }
      }
      for await (const file of uploadFiles()) {
        const content = await fs.readFile(file.absolute);
        fileCount += 1;
        yield `${EJSON.stringify({ kind: 'file', path: file.relative, content: content.toString('base64') })}\n`;
      }
    };
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    await pipeline(Readable.from(records()), zlib.createGzip(), cipher,
      require('fs').createWriteStream(filename, { flags: 'wx', mode: 0o600 }));
    const stat = await fs.stat(filename);
    if (stat.size > MAX_RESTORE_BYTES) throw ApiError.badRequest('Backup exceeds restore size limit');
    backup.status = 'ready';
    backup.authTag = cipher.getAuthTag().toString('hex');
    backup.sizeBytes = stat.size;
    backup.checksum = await checksumFile(filename);
    backup.collectionCounts = counts;
    backup.fileCount = fileCount;
    await backup.save();
    if (automatic) await BackupPolicy.findByIdAndUpdate('current', { $set: { lastAutomaticAt: new Date() } }, { upsert: true });
    if (actorId) await record({ actorId, action: 'data.backup.create', targetType: 'backup', targetId: backup.id,
      meta: { automatic, sizeBytes: backup.sizeBytes, collectionCounts: counts, fileCount }, ip });
    return backup;
  } catch (error) {
    backup.status = 'failed';
    backup.error = error.message;
    await backup.save();
    await fs.unlink(filename).catch(() => {});
    throw error;
  }
}

// F5: cho phép FE hiển thị "Sẽ xóa {n} bản sao đã hết hạn." trong hộp xác nhận trước khi dọn.
async function countExpired() {
  return Backup.countDocuments({ expiresAt: { $lte: new Date() } });
}

async function deleteExpired(actorId = null, ip = '') {
  const expired = await Backup.find({ expiresAt: { $lte: new Date() } });
  let deleted = 0;
  for (const backup of expired) {
    await fs.unlink(backupPath(backup)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await backup.deleteOne();
    deleted += 1;
  }
  if (actorId) await record({ actorId, action: 'data.backup.cleanup', targetType: 'backup',
    targetId: 'expired', meta: { deleted }, ip });
  return { deleted };
}

async function verifyBackup(backup) {
  const id = String(backup._id);
  if (backup.status !== 'ready') return { id, valid: false, reason: 'Backup is not ready' };
  try {
    const filename = backupPath(backup);
    const stat = await fs.stat(filename);
    if (stat.size !== backup.sizeBytes) return { id, valid: false, reason: 'Size mismatch' };
    if (await checksumFile(filename) !== backup.checksum) return { id, valid: false, reason: 'Checksum mismatch' };
    return { id, valid: true, sizeBytes: stat.size, collectionCounts: backup.collectionCounts };
  } catch (error) {
    return { id, valid: false, reason: error.code === 'ENOENT' ? 'File missing' : error.message };
  }
}

async function checkIntegrity(query) {
  const { items } = await listBackups(query);
  const references = [
    [StudentSubject, 'owner', User], [StudentSubject, 'concept', Concept],
    [Assessment, 'owner', User], [Assessment, 'concept', Concept],
    [Planning, 'owner', User], [Mastery, 'owner', User],
  ];
  const referenceChecks = await Promise.all(references.map(async ([source, field, target]) => {
    const rows = await mongoose.connection.db.collection(source.collection.name).aggregate([
      { $match: { [field]: { $type: 'objectId' } } },
      { $lookup: { from: target.collection.name, localField: field, foreignField: '_id', as: '_target' } },
      { $match: { _target: { $size: 0 } } },
      { $count: 'invalidCount' },
    ]).toArray();
    return { collection: source.collection.name, field, target: target.collection.name,
      invalidCount: rows[0]?.invalidCount || 0 };
  }));
  return { checkedAt: new Date(), backups: await Promise.all(items.map(verifyBackup)), references: referenceChecks };
}

async function restoreBackup(id, actorId, ip) {
  const key = encryptionKey();
  const backup = await Backup.findById(id);
  if (!backup) throw ApiError.notFound('Backup not found');
  const verification = await verifyBackup(backup);
  if (!verification.valid) throw ApiError.badRequest(`Backup integrity check failed: ${verification.reason}`);
  if (backup.sizeBytes > MAX_RESTORE_BYTES) throw ApiError.badRequest('Backup exceeds restore size limit');
  const encrypted = await fs.readFile(backupPath(backup));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(backup.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(backup.authTag, 'hex'));
  const plain = zlib.gunzipSync(Buffer.concat([decipher.update(encrypted), decipher.final()]),
    { maxOutputLength: 500 * 1024 * 1024 }).toString('utf8');
  const targetName = `restore_${backup.id}`;
  const target = mongoose.connection.client.db(targetName);
  const targetUploadDir = restoredUploadDir(backup);
  if ((await target.listCollections({}, { nameOnly: true }).toArray()).length) {
    throw ApiError.conflict('Restore target already exists', 'RESTORE_TARGET_EXISTS');
  }
  await fs.mkdir(path.dirname(targetUploadDir), { recursive: true });
  try {
    // Claim the restore destination before touching its database. Only the owner can clean it up.
    await fs.mkdir(targetUploadDir);
  } catch (error) {
    if (error.code === 'EEXIST') throw ApiError.conflict('Restore upload target already exists', 'RESTORE_TARGET_EXISTS');
    throw error;
  }
  const counts = {};
  let restoredFileCount = 0;
  try {
    const batches = new Map();
    const indexSpecs = new Map();
    for (const line of plain.split('\n')) {
      if (!line) continue;
      const entry = EJSON.parse(line, { relaxed: false });
      if (entry.kind === 'file') {
        const file = safeRestoredFile(targetUploadDir, entry.path);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, Buffer.from(entry.content, 'base64'), { flag: 'wx', mode: 0o600 });
        restoredFileCount += 1;
        continue;
      }
      if (!/^[a-zA-Z0-9_.-]+$/.test(entry.collection) || entry.collection.startsWith('system.')) {
        throw ApiError.badRequest('Invalid collection in backup');
      }
      if (entry.kind === 'indexes') {
        indexSpecs.set(entry.collection, entry.indexes);
        continue;
      }
      if (entry.kind !== 'document' || !entry.document || typeof entry.document !== 'object') {
        throw ApiError.badRequest('Invalid backup entry');
      }
      const batch = batches.get(entry.collection) || [];
      batch.push(entry.document);
      batches.set(entry.collection, batch);
      if (batch.length >= 500) {
        await target.collection(entry.collection).insertMany(batch, { ordered: true });
        counts[entry.collection] = (counts[entry.collection] || 0) + batch.length;
        batches.set(entry.collection, []);
      }
    }
    for (const [name, batch] of batches) {
      if (batch.length) await target.collection(name).insertMany(batch, { ordered: true });
      counts[name] = (counts[name] || 0) + batch.length;
    }
    for (const [name, expected] of backup.collectionCounts) {
      if ((counts[name] || 0) !== expected) throw ApiError.badRequest('Restored document count mismatch');
    }
    if (restoredFileCount !== backup.fileCount) throw ApiError.badRequest('Restored file count mismatch');
    await replayDeletions(target, targetUploadDir);
    for (const name of Object.keys(counts)) counts[name] = await target.collection(name).countDocuments();
    restoredFileCount = 0;
    for await (const file of uploadFiles(targetUploadDir)) {
      if (file.relative) restoredFileCount += 1;
    }
    for (const [name, specs] of indexSpecs) {
      for (const spec of specs) {
        if (spec.name === '_id_') continue;
        const { key, name: indexName, unique, sparse, expireAfterSeconds, partialFilterExpression, collation } = spec;
        const options = Object.fromEntries(Object.entries({ name: indexName, unique, sparse,
          expireAfterSeconds, partialFilterExpression, collation }).filter(([, value]) => value != null));
        await target.collection(name).createIndex(key, options);
      }
    }
  } catch (error) {
    await target.dropDatabase().catch(() => {});
    await fs.rm(targetUploadDir, { recursive: true, force: true });
    throw error;
  }
  await record({ actorId, action: 'data.backup.restore', targetType: 'backup', targetId: id,
    meta: { targetDatabase: targetName, collectionCounts: counts, targetUploadDir }, ip });
  return { targetDatabase: targetName, targetUploadDir, collectionCounts: counts,
    fileCount: restoredFileCount, restoredAt: new Date() };
}

async function storage() {
  const stats = await mongoose.connection.db.stats();
  const backups = await Backup.aggregate([{ $match: { status: 'ready' } }, { $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: '$sizeBytes' } } }]);
  return { database: { collections: stats.collections, dataBytes: stats.dataSize, storageBytes: stats.storageSize,
    indexBytes: stats.indexSize }, backups: { count: backups[0]?.count || 0, sizeBytes: backups[0]?.bytes || 0 } };
}

async function runScheduledBackup() {
  const policy = await getPolicy();
  try {
    if (policy.automaticEnabled && (!policy.lastAutomaticAt || Date.now() - new Date(policy.lastAutomaticAt).getTime() >= policy.intervalHours * 3600000)) {
      await createBackup(null, '', true);
    }
  } finally {
    await deleteExpired();
    await SystemEvent.deleteMany({ createdAt: { $lt: new Date(Date.now() - policy.systemLogRetentionDays * 86400000) } });
  }
}

let schedulerBusy = false;
function startBackupScheduler(logger) {
  const tick = async () => {
    if (schedulerBusy) return;
    schedulerBusy = true;
    try { await runScheduledBackup(); }
    catch (error) { logger.error({ err: error }, 'Scheduled backup failed'); }
    finally { schedulerBusy = false; }
  };
  const timer = setInterval(tick, 60 * 60 * 1000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}

module.exports = { getPolicy, updatePolicy, listBackups, createBackup, deleteExpired, countExpired,
  restoreBackup, checkIntegrity, storage, runScheduledBackup, startBackupScheduler };
