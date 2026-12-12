import * as notificationRepo from '../repositories/notifications.js';
import logger from '../utils/logger.js';

const notificationLogger = logger.child({ layer: 'service', module: 'notifications' });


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
