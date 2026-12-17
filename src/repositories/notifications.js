import { NotificationStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { toPage } from '../utils/pagination.js';

// Find / List
export const listForRecipient = async ({ recipient_id, status, page, limit }) => {
  const where = {
    recipient_id,
    ...(status && { status }),
  };

  const [items, total] = await prisma.$transaction([
    prisma.notification.findMany({
      where,
      orderBy: { created_at: 'desc' },
      ...toPage({ page, limit }),
    }),
    prisma.notification.count({ where }),
  ]);

  return { items, total };
};

export const countUnread = (recipient_id, db = prisma) =>
  db.notification.count({
    where: { recipient_id, status: NotificationStatus.UNREAD },
  });

export const findUnreadByLink = ({ recipient_id, type, link }, db = prisma) =>
  db.notification.findFirst({
    where: { recipient_id, type, link, status: NotificationStatus.UNREAD },
    select: { notification_id: true },
  });

// Create / Update
export const create = ({ recipient_id, type, message, link = null }, db = prisma) =>
  db.notification.create({ data: { recipient_id, type, message, link } });

// attach: keeps the ERD's 1:1 noti_id columns pointing to the LATEST notification about that row.
// (`Message` is attached in repositories/chats.js because its primary key is composite.)
const ATTACHABLE = Object.freeze({
  jobApplication: 'app_id',
  jobInvitation: 'inv_id',
  milestone: 'm_id',
  payment: 'p_id',
});

export const attach = ({ model, id }, notification_id, db = prisma) => {
  const idField = ATTACHABLE[model];
  if (!idField) throw new Error(`Cannot attach a notification to unknown model: ${model}`);
  return db[model].update({ where: { [idField]: id }, data: { noti_id: notification_id } });
};

// Stored procedure (migration simple_stored_procedures). Always tagged template so args are parameterized.
export const markRead = async (notification_id, recipient_id, db = prisma) => {
  const [result] =
    await db.$queryRaw`CALL mark_notification_read(${notification_id}::uuid, ${recipient_id}::uuid)`;
  return result.updated_count;
};

export const markReadByLink = async ({ recipient_id, type, link }, db = prisma) => {
  const { count } = await db.notification.updateMany({
    where: { recipient_id, type, link, status: NotificationStatus.UNREAD },
    data: { status: NotificationStatus.READ },
  });
  return count;
};
