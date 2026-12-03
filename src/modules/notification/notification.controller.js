const asyncHandler = require('../../utils/asyncHandler');
const { ok, created, noContent } = require('../../utils/response');
const service = require('./notification.service');
const { ROLES } = require('../../shared/roles');

const createCtrl = asyncHandler(async (req, res) => {
  const item = await service.create(req.user.id, req.body);
  return created(res, item);
});

const listCtrl = asyncHandler(async (req, res) => {
  const { items, meta } =
    req.user.role === ROLES.ADMIN
      ? await service.listAll(req.query)
      : await service.listForOwner(req.user.id, req.query);
  return ok(res, items, 'OK', meta);
});

const getCtrl = asyncHandler(async (req, res) => {
  const item = await service.getOwned(req.params.id, req.user);
  return ok(res, item);
});

const updateStatusCtrl = asyncHandler(async (req, res) => {
  const item = await service.updateStatus(req.params.id, req.user.id, req.body.status);
  return ok(res, item, 'Status updated');
});

const removeCtrl = asyncHandler(async (req, res) => {
  await service.remove(req.params.id, req.user);
  return noContent(res);
});

const markReadCtrl = asyncHandler(async (req, res) => {
  const item = await service.markRead(req.params.id, req.user.id, req.user.role === ROLES.ADMIN);
  return ok(res, item, 'Marked as read');
});

const markAllReadCtrl = asyncHandler(async (req, res) => {
  await service.markAllRead(req.user.id, req.user.role === ROLES.ADMIN);
  return ok(res, null, 'All marked as read');
});

// B9: admin compose — real fan-out to the targeted students.
const broadcastCreateCtrl = asyncHandler(async (req, res) => {
  const result = await service.broadcastCreate(req.user.id, req.body);
  return created(res, result);
});

// B9: "Đã gửi" history.
const listBroadcastsCtrl = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listBroadcasts(req.query);
  return ok(res, items, 'OK', meta);
});

module.exports = {
  createCtrl,
  listCtrl,
  getCtrl,
  updateStatusCtrl,
  removeCtrl,
  markReadCtrl,
  markAllReadCtrl,
  broadcastCreateCtrl,
  listBroadcastsCtrl,
};
