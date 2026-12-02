const crypto = require('crypto');
const dns = require('dns');
const fs = require('fs/promises');
const path = require('path');
require('dotenv').config();
process.env.BACKUP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
const testUploadDir = path.resolve(__dirname, '../uploads', `dataops_smoke_${Date.now()}`);
process.env.STORAGE_UPLOAD_DIR = testUploadDir;

const mongoose = require('mongoose');
require('../src/modules/account/account.auth.model');
const env = require('../src/config/env');
const service = require('../src/modules/data-retention/backup.service');

const dbName = `navilearn_dataops_test_${Date.now()}`;
let backup;

async function main() {
  dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);
  await mongoose.connect(env.MONGODB_URI, { dbName, serverSelectionTimeoutMS: 10000 });
  await mongoose.connection.db.collection('sample_records').insertOne({
    _id: new mongoose.Types.ObjectId(), title: 'restore smoke', at: new Date('2026-01-02T00:00:00Z'),
  });
  await mongoose.connection.db.collection('sample_records').createIndex({ title: 1 }, { unique: true });
  await fs.mkdir(path.join(testUploadDir, 'avatars'), { recursive: true });
  await fs.writeFile(path.join(testUploadDir, 'avatars', 'sample.txt'), 'uploaded file');
  backup = await service.createBackup();
  if (backup.status !== 'ready') throw new Error('Backup was not completed');
  const integrity = await service.checkIntegrity({ page: 1, limit: 20 });
  if (!integrity.backups.find((item) => item.id === backup.id)?.valid) {
    throw new Error(`Backup checksum failed: ${JSON.stringify(integrity.backups)}`);
  }
  const backupFile = path.resolve(env.STORAGE_UPLOAD_DIR, 'backups', backup.filename);
  const encrypted = await fs.readFile(backupFile);
  const changed = Buffer.from(encrypted);
  changed[0] ^= 1;
  await fs.writeFile(backupFile, changed);
  const tampered = await service.checkIntegrity({ page: 1, limit: 20 });
  if (tampered.backups.find((item) => item.id === backup.id)?.valid) throw new Error('Tampered backup was accepted');
  await fs.writeFile(backupFile, encrypted);
  const attempts = await Promise.allSettled([
    service.restoreBackup(backup.id, new mongoose.Types.ObjectId()),
    service.restoreBackup(backup.id, new mongoose.Types.ObjectId()),
  ]);
  const completed = attempts.filter((attempt) => attempt.status === 'fulfilled');
  const conflicts = attempts.filter((attempt) => attempt.status === 'rejected'
    && attempt.reason.code === 'RESTORE_TARGET_EXISTS');
  if (completed.length !== 1 || conflicts.length !== 1) {
    const outcomes = attempts.map((attempt) => attempt.status === 'fulfilled'
      ? 'restored'
      : `${attempt.reason.code ?? 'error'}: ${attempt.reason.message}`);
    throw new Error(`Expected one restored backup and one conflict, got ${outcomes.join(' / ')}`);
  }
  const result = completed[0].value;
  const restored = await mongoose.connection.client.db(result.targetDatabase)
    .collection('sample_records').findOne({ title: 'restore smoke' });
  if (!restored || restored.at.toISOString() !== '2026-01-02T00:00:00.000Z') {
    throw new Error('Restored data differs from source');
  }
  const indexes = await mongoose.connection.client.db(result.targetDatabase)
    .collection('sample_records').listIndexes().toArray();
  if (!indexes.some((index) => index.name === 'title_1' && index.unique)) {
    throw new Error('Restored index differs from source');
  }
  const restoredFile = await fs.readFile(path.join(result.targetUploadDir, 'avatars', 'sample.txt'), 'utf8');
  if (restoredFile !== 'uploaded file') throw new Error('Restored upload differs from source');
  console.log('Backup, checksum and isolation between concurrent restores passed');
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (mongoose.connection.readyState === 1) {
    if (backup) await mongoose.connection.client.db(`restore_${backup.id}`).dropDatabase().catch(() => {});
    await mongoose.connection.db.dropDatabase().catch(() => {});
  }
  if (backup && /^[a-f0-9]{24}\.bin$/.test(backup.filename)) {
    await fs.unlink(path.resolve(env.STORAGE_UPLOAD_DIR, 'backups', backup.filename)).catch(() => {});
  }
  if (testUploadDir.startsWith(`${path.resolve(__dirname, '../uploads')}${path.sep}`)) {
    await fs.rm(testUploadDir, { recursive: true, force: true });
  }
  await mongoose.disconnect();
});
