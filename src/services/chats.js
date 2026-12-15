import { NotificationType } from '@prisma/client';
import * as chatRepo from '../repositories/chats.js';
import * as providerRepo from '../repositories/providers.js';
import * as applicationRepo from '../repositories/applications.js';
import * as invitationRepo from '../repositories/invitations.js';
import * as notificationRepo from '../repositories/notifications.js';
import { runInTransaction } from '../repositories/transaction.js';
import { notify } from './notifications.js';
import {
  canViewChat,
  chatScopeFor,
  canStartChat,
  counterpartOf,
} from '../policies/chats.js';
import { ROLES } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import logger from '../utils/logger.js';

const chatLogger = logger.child({ layer: 'service', module: 'chats' });

const WRONG_OPEN_FIELD_MESSAGE =
  'Clients open chats with provider_id; providers open chats with client_id';
const NO_RELATIONSHIP_MESSAGE =
  'You can only message clients you have an application or invitation with';
const CLOSED_CHAT_MESSAGE = 'This conversation is closed';

// Formatting
const displayName = (user) => [user?.fname, user?.lname].filter(Boolean).join(' ');

const formatCounterpart = (counterpart) => {
  if (!counterpart?.u_id) return null;
  return {
    u_id: counterpart.u_id,
    name: displayName(counterpart.user),
  };
};

const formatMessage = (viewer, message) => ({
  chat_id: message.chat_id,
  msg_id: message.msg_id,
  sender_id: message.sender_id,
  content: message.content,
  sent_at: message.sent_at,
  read_at: message.read_at,
  isMine: message.sender_id === viewer.u_id,
});

const formatChatSummary = (viewer, chat) => {
  const cp = counterpartOf(viewer, chat);
  const latest = chat.messages?.[0] ?? null;

  return {
    chat_id: chat.chat_id,
    counterpart: formatCounterpart(cp),
    lastMessage: latest
      ? {
          content: latest.content,
          sent_at: latest.sent_at,
          isMine: latest.sender_id === viewer.u_id,
        }
      : null,
    unreadCount: chat._count?.messages ?? 0,
    created_at: chat.created_at,
  };
};

const formatChat = (viewer, chat) => ({
  chat_id: chat.chat_id,
  client_id: chat.client_id,
  provider_id: chat.provider_id,
  counterpart: formatCounterpart(counterpartOf(viewer, chat)),
  created_at: chat.created_at,
});

const lastActivityTime = (chat) => {
  const ts = chat.messages?.[0]?.sent_at ?? chat.created_at;
  return ts ? new Date(ts).getTime() : 0;
};

const loadVisibleChat = async (viewer, chatId) => {
  chatScopeFor(viewer);
  const chat = await chatRepo.findById(chatId);
  if (!chat || !canViewChat(viewer, chat)) {
    throw new NotFoundError('Chat');
  }
  return chat;
};

// Queries
export const listChats = async (viewer) => {
  const scope = chatScopeFor(viewer);
  const chats = await chatRepo.listForUser(scope);
  const sorted = [...chats].sort((a, b) => lastActivityTime(b) - lastActivityTime(a));

  return {
    items: sorted.map((chat) => formatChatSummary(viewer, chat)),
  };
};

export const listMessages = async (viewer, chatId, { before, limit }) => {
  await loadVisibleChat(viewer, chatId);
  const messages = await chatRepo.listMessages({ chat_id: chatId, before, limit });
  const items = messages.map((message) => formatMessage(viewer, message));
  const nextCursor = items.length === limit ? items[items.length - 1].sent_at : null;

  return { items, nextCursor };
};

// Mutations
export const openChat = async (viewer, { provider_id, client_id }) => {
  chatScopeFor(viewer);

  let clientId;
  let providerId;

  if (viewer.role === ROLES.CLIENT) {
    if (!provider_id) throw new AppError(WRONG_OPEN_FIELD_MESSAGE, 400);

    const providerVerified = await providerRepo.isVerified(provider_id);
    const allowed = canStartChat(
      viewer,
      { u_id: provider_id, role: ROLES.PROVIDER },
      { providerVerified }
    );
    if (!allowed) {
      chatLogger.warn(
        { userId: viewer.u_id, providerId: provider_id },
        'Chat open blocked: provider not verified or not found'
      );
      throw new NotFoundError('Provider');
    }

    clientId = viewer.u_id;
    providerId = provider_id;
  } else {
    if (!client_id) throw new AppError(WRONG_OPEN_FIELD_MESSAGE, 400);

    const [hasApplication, hasInvitation] = await Promise.all([
      applicationRepo.existsBetween(client_id, viewer.u_id),
      invitationRepo.existsBetween(client_id, viewer.u_id),
    ]);
    const allowed = canStartChat(
      viewer,
      { u_id: client_id, role: ROLES.CLIENT },
      { hasApplicationOrInvitation: hasApplication || hasInvitation }
    );
    if (!allowed) {
      chatLogger.warn(
        { userId: viewer.u_id, clientId: client_id },
        'Chat open blocked: no application or invitation with client'
      );
      throw new AppError(NO_RELATIONSHIP_MESSAGE, 403);
    }

    clientId = client_id;
    providerId = viewer.u_id;
  }

  const { chat, created } = await chatRepo.openOrGet({
    client_id: clientId,
    provider_id: providerId,
  });

  if (created) {
    chatLogger.info({ userId: viewer.u_id, chatId: chat.chat_id }, 'Chat opened');
  } else {
    chatLogger.debug({ userId: viewer.u_id, chatId: chat.chat_id }, 'Existing chat retrieved');
  }

  return { chat: formatChat(viewer, chat), created };
};

// Holds all send logic so a future Socket.IO handler can call this directly without duplication.
export const sendMessage = async (viewer, chatId, { content }) => {
  const chat = await loadVisibleChat(viewer, chatId);
  const cp = counterpartOf(viewer, chat);
  if (!cp?.u_id) {
    throw new AppError(CLOSED_CHAT_MESSAGE, 409);
  }

  const link = `/chats/${chatId}`;
  const senderUser = viewer.u_id === chat.client_id ? chat.client?.user : chat.provider?.user;
  const senderName = displayName(senderUser) || 'Someone';

  const message = await runInTransaction(async (tx) => {
    const created = await chatRepo.createMessage(
      { chat_id: chatId, sender_id: viewer.u_id, content },
      tx
    );

    const existingNoti = await notificationRepo.findUnreadByLink(
      { recipient_id: cp.u_id, type: NotificationType.NEW_MESSAGE, link },
      tx
    );

    if (!existingNoti) {
      const notification = await notify(
        {
          recipientId: cp.u_id,
          type: NotificationType.NEW_MESSAGE,
          message: `New message from ${senderName}`,
          link,
        },
        tx
      );
      await chatRepo.attachNotification(
        { chat_id: chatId, msg_id: created.msg_id },
        notification.notification_id,
        tx
      );
    }

    return created;
  });

  // Never log message content
  chatLogger.debug({ userId: viewer.u_id, chatId, msgId: message.msg_id }, 'Chat message sent');
  return { message: formatMessage(viewer, message) };
};

export const markChatRead = async (viewer, chatId) => {
  await loadVisibleChat(viewer, chatId);
  const link = `/chats/${chatId}`;

  const updated = await runInTransaction(async (tx) => {
    const count = await chatRepo.markCounterpartRead(
      { chat_id: chatId, readerId: viewer.u_id },
      tx
    );
    await notificationRepo.markReadByLink(
      { recipient_id: viewer.u_id, type: NotificationType.NEW_MESSAGE, link },
      tx
    );
    return count;
  });

  chatLogger.debug({ userId: viewer.u_id, chatId, updated }, 'Chat messages marked as read');
  return { updated };
};
