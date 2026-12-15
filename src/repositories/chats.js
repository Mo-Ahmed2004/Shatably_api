import prisma from '../config/DBconnection.js';
import { ROLES } from '../utils/constants.js';

// Projections
const participantUserSelect = {
  u_id: true,
  fname: true,
  lname: true,
};

const chatParticipantsInclude = {
  client: { select: { user: { select: participantUserSelect } } },
  provider: { select: { user: { select: participantUserSelect } } },
};

// Find / List
export const findById = (chat_id, db = prisma) =>
  db.chat.findUnique({
    where: { chat_id },
    include: chatParticipantsInclude,
  });

export const findByParticipants = ({ client_id, provider_id }, db = prisma) =>
  db.chat.findUnique({
    where: { client_id_provider_id: { client_id, provider_id } },
    include: chatParticipantsInclude,
  });

export const listForUser = ({ userId, role }, db = prisma) => {
  const where = role === ROLES.CLIENT ? { client_id: userId } : { provider_id: userId };

  return db.chat.findMany({
    where,
    include: {
      ...chatParticipantsInclude,
      messages: {
        orderBy: { sent_at: 'desc' },
        take: 1,
      },
      _count: {
        select: {
          messages: {
            where: { read_at: null, sender_id: { not: userId } },
          },
        },
      },
    },
    orderBy: { created_at: 'desc' },
  });
};

export const listMessages = ({ chat_id, before, limit }, db = prisma) =>
  db.message.findMany({
    where: {
      chat_id,
      ...(before && { sent_at: { lt: before } }),
    },
    orderBy: { sent_at: 'desc' },
    take: limit,
  });

// Create / Update
export const openOrGet = async ({ client_id, provider_id }, db = prisma) => {
  const existing = await findByParticipants({ client_id, provider_id }, db);
  if (existing) return { chat: existing, created: false };

  try {
    const chat = await db.chat.create({
      data: { client_id, provider_id },
      include: chatParticipantsInclude,
    });
    return { chat, created: true };
  } catch (err) {
    if (err.code === 'P2002') {
      const chat = await findByParticipants({ client_id, provider_id }, db);
      if (chat) return { chat, created: false };
    }
    throw err;
  }
};

export const createMessage = ({ chat_id, sender_id, content }, db = prisma) =>
  db.message.create({
    data: { chat_id, sender_id, content },
  });

export const attachNotification = ({ chat_id, msg_id }, notification_id, db = prisma) =>
  db.message.update({
    where: { chat_id_msg_id: { chat_id, msg_id } },
    data: { noti_id: notification_id },
  });

export const markCounterpartRead = async ({ chat_id, readerId }, db = prisma) => {
  const { count } = await db.message.updateMany({
    where: {
      chat_id,
      read_at: null,
      sender_id: { not: readerId },
    },
    data: { read_at: new Date() },
  });
  return count;
};
