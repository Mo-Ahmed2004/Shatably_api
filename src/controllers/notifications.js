import * as notificationService from '../services/notifications.js';

// Queries
export const listMine = async (req, res) => {
  const data = await notificationService.listMine(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

export const unreadCount = async (req, res) => {
  const data = await notificationService.unreadCount(req.user);
  res.status(200).json({ status: 'success', data });
};

// Mutations
export const markRead = async (req, res) => {
  const data = await notificationService.markRead(req.user, req.params.notificationId);
  res.status(200).json({ status: 'success', data });
};
