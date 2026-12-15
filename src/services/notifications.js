import { NotificationStatus } from '@prisma/client';
import * as notificationRepo from '../repositories/notifications.js';
import { notificationScopeFor } from '../policies/notifications.js';
import { NotFoundError } from '../utils/customError.js';
import { pageMeta } from '../utils/pagination.js';
import logger from '../utils/logger.js';

const notificationLogger = logger.child({ layer: 'service', module: 'notifications' });

// Queries
export const listMine = async (viewer, query) => {
  const { recipient_id } = notificationScopeFor(viewer);
  const { items, total } = await notificationRepo.listForRecipient({
    recipient_id,
    status: query.status,
    page: query.page,
    limit: query.limit,
  });

  return {
    items,
    meta: pageMeta(query, total),
  };
};

export const unreadCount = async (viewer) => {
  const { recipient_id } = notificationScopeFor(viewer);
  const count = await notificationRepo.countUnread(recipient_id);
  return { count };
};

// Mutations
export const markRead = async (viewer, notificationId) => {
  const { recipient_id } = notificationScopeFor(viewer);
  const updated = await notificationRepo.markRead(notificationId, recipient_id);
  if (updated === 0) throw new NotFoundError('Notification');

  notificationLogger.debug(
    { userId: viewer.u_id, notificationId },
    'Notification marked as read'
  );
  return { notification_id: notificationId, status: NotificationStatus.READ };
};

// Internal creation helpers (used inside service transactions)
export const notify = async ({ recipientId, type, message, link = null, attachTo = null }, db) => {
  const notification = await notificationRepo.create(
    { recipient_id: recipientId, type, message, link },
    db
  );
  if (attachTo) await notificationRepo.attach(attachTo, notification.notification_id, db);

  notificationLogger.debug(
    { recipientId, type, notificationId: notification.notification_id },
    'Notification created'
  );
  return notification;
};

export const notifyMany = (list, db) => Promise.all(list.map((n) => notify(n, db)));
