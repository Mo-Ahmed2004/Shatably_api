import prisma from '../config/DBconnection.js';

// Create / Update
export const create = ({ recipient_id, type, message, link = null }, db = prisma) =>
  db.notification.create({ data: { recipient_id, type, message, link } });

// attach: keeps the ERD's 1:1 noti_id columns pointing to the LATEST notification about that row.
// (`Message` is attached in Phase 7 because its primary key is composite.)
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
