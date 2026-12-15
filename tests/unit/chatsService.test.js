import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationType } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';
import { AppError, NotFoundError } from '../../src/utils/customError.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockChatRepo = {
  findById: mock.fn(),
  listForUser: mock.fn(),
  openOrGet: mock.fn(),
  listMessages: mock.fn(),
  createMessage: mock.fn(),
  attachNotification: mock.fn(),
  markCounterpartRead: mock.fn(),
};

const mockProviderRepo = {
  isVerified: mock.fn(),
};

const mockApplicationRepo = {
  existsBetween: mock.fn(),
};

const mockInvitationRepo = {
  existsBetween: mock.fn(),
};

const mockNotificationRepo = {
  findUnreadByLink: mock.fn(),
  markReadByLink: mock.fn(),
};

const mockNotificationService = {
  notify: mock.fn(),
};

const fakeTx = { name: 'tx' };
const mockTransaction = {
  runInTransaction: mock.fn(async (work) => work(fakeTx)),
};

const mockChildLogger = {
  debug: mock.fn(),
  info: mock.fn(),
  warn: mock.fn(),
  error: mock.fn(),
};

const mockLogger = {
  child: mock.fn(() => mockChildLogger),
};

let chatService;

before(async () => {
  mock.module('../../src/repositories/chats.js', { exports: mockChatRepo });
  mock.module('../../src/repositories/providers.js', { exports: mockProviderRepo });
  mock.module('../../src/repositories/applications.js', { exports: mockApplicationRepo });
  mock.module('../../src/repositories/invitations.js', { exports: mockInvitationRepo });
  mock.module('../../src/repositories/notifications.js', { exports: mockNotificationRepo });
  mock.module('../../src/services/notifications.js', { exports: mockNotificationService });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/utils/logger.js', { exports: { default: mockLogger } });

  chatService = await import('../../src/services/chats.js');
});

const client = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makeChat = (overrides = {}) => ({
  chat_id: 'chat-1',
  client_id: client.u_id,
  provider_id: provider.u_id,
  created_at: new Date('2026-05-01T10:00:00.000Z'),
  client: { user: { u_id: client.u_id, fname: 'Sara', lname: 'Hassan' } },
  provider: { user: { u_id: provider.u_id, fname: 'Omar', lname: 'Ali' } },
  ...overrides,
});

describe('services/chats', () => {
  beforeEach(() => {
    Object.values(mockChatRepo).forEach((fn) => fn.mock.resetCalls());
    mockProviderRepo.isVerified.mock.resetCalls();
    mockApplicationRepo.existsBetween.mock.resetCalls();
    mockInvitationRepo.existsBetween.mock.resetCalls();
    mockNotificationRepo.findUnreadByLink.mock.resetCalls();
    mockNotificationRepo.markReadByLink.mock.resetCalls();
    mockNotificationService.notify.mock.resetCalls();
    mockTransaction.runInTransaction.mock.resetCalls();
    Object.values(mockChildLogger).forEach((fn) => fn.mock.resetCalls());
  });

  describe('listChats', () => {
    it('sorts chats by latest message activity (or created_at fallback) and formats summaries', async () => {
      const olderCreatedNewerMsg = makeChat({
        chat_id: 'chat-a',
        created_at: new Date('2026-05-01T08:00:00.000Z'),
        messages: [
          {
            content: 'Latest ping',
            sent_at: new Date('2026-05-02T12:00:00.000Z'),
            sender_id: provider.u_id,
          },
        ],
        _count: { messages: 2 },
      });
      const newerCreatedNoMsg = makeChat({
        chat_id: 'chat-b',
        created_at: new Date('2026-05-01T12:00:00.000Z'),
        messages: [],
        _count: { messages: 0 },
      });

      mockChatRepo.listForUser.mock.mockImplementationOnce(async () => [
        newerCreatedNoMsg,
        olderCreatedNewerMsg,
      ]);

      const { items } = await chatService.listChats(client);
      assert.equal(items.length, 2);
      assert.equal(items[0].chat_id, 'chat-a');
      assert.deepEqual(items[0].counterpart, { u_id: provider.u_id, name: 'Omar Ali' });
      assert.deepEqual(items[0].lastMessage, {
        content: 'Latest ping',
        sent_at: new Date('2026-05-02T12:00:00.000Z'),
        isMine: false,
      });
      assert.equal(items[0].unreadCount, 2);

      assert.equal(items[1].chat_id, 'chat-b');
      assert.equal(items[1].lastMessage, null);
      assert.equal(items[1].unreadCount, 0);
    });

    it('rejects admins with 403', async () => {
      await assert.rejects(
        () => chatService.listChats(admin),
        (err) => err instanceof AppError && err.statusCode === 403
      );
      assert.equal(mockChatRepo.listForUser.mock.callCount(), 0);
    });
  });

  describe('openChat', () => {
    it('opens a chat for client -> verified provider (created: true, then created: false)', async () => {
      mockProviderRepo.isVerified.mock.mockImplementation(async () => true);
      mockChatRepo.openOrGet.mock.mockImplementationOnce(async () => ({
        chat: makeChat(),
        created: true,
      }));

      const first = await chatService.openChat(client, { provider_id: provider.u_id });
      assert.equal(first.created, true);
      assert.equal(first.chat.chat_id, 'chat-1');
      assert.equal(mockChildLogger.info.mock.callCount(), 1);

      mockChatRepo.openOrGet.mock.mockImplementationOnce(async () => ({
        chat: makeChat(),
        created: false,
      }));

      const second = await chatService.openChat(client, { provider_id: provider.u_id });
      assert.equal(second.created, false);
      assert.equal(second.chat.chat_id, 'chat-1');
      assert.equal(mockChildLogger.info.mock.callCount(), 1);
      assert.equal(mockChildLogger.debug.mock.callCount(), 1);
    });

    it('returns 400 when client sends client_id or provider sends provider_id', async () => {
      await assert.rejects(
        () => chatService.openChat(client, { client_id: otherClient.u_id }),
        (err) => err instanceof AppError && err.statusCode === 400
      );
      await assert.rejects(
        () => chatService.openChat(provider, { provider_id: 'prov-2' }),
        (err) => err instanceof AppError && err.statusCode === 400
      );
    });

    it('returns 404 when client tries to chat with an unverified or missing provider', async () => {
      mockProviderRepo.isVerified.mock.mockImplementationOnce(async () => false);

      await assert.rejects(
        () => chatService.openChat(client, { provider_id: provider.u_id }),
        (err) => err instanceof NotFoundError && err.statusCode === 404
      );
      assert.equal(mockChatRepo.openOrGet.mock.callCount(), 0);
    });

    it('returns 403 when provider has neither an application nor an invitation with client', async () => {
      mockApplicationRepo.existsBetween.mock.mockImplementationOnce(async () => false);
      mockInvitationRepo.existsBetween.mock.mockImplementationOnce(async () => false);

      await assert.rejects(
        () => chatService.openChat(provider, { client_id: client.u_id }),
        (err) => err instanceof AppError && err.statusCode === 403
      );
      assert.equal(mockChatRepo.openOrGet.mock.callCount(), 0);
    });

    it('allows provider to open chat when an application or invitation exists', async () => {
      mockApplicationRepo.existsBetween.mock.mockImplementationOnce(async () => true);
      mockInvitationRepo.existsBetween.mock.mockImplementationOnce(async () => false);
      mockChatRepo.openOrGet.mock.mockImplementationOnce(async () => ({
        chat: makeChat(),
        created: true,
      }));

      const viaApp = await chatService.openChat(provider, { client_id: client.u_id });
      assert.equal(viaApp.created, true);
      assert.deepEqual(viaApp.chat.counterpart, { u_id: client.u_id, name: 'Sara Hassan' });

      mockApplicationRepo.existsBetween.mock.mockImplementationOnce(async () => false);
      mockInvitationRepo.existsBetween.mock.mockImplementationOnce(async () => true);
      mockChatRepo.openOrGet.mock.mockImplementationOnce(async () => ({
        chat: makeChat(),
        created: false,
      }));

      const viaInv = await chatService.openChat(provider, { client_id: client.u_id });
      assert.equal(viaInv.created, false);
    });
  });

  describe('listMessages', () => {
    it('returns 404 for non-participant and computes isMine + nextCursor for participant', async () => {
      mockChatRepo.findById.mock.mockImplementationOnce(async () => makeChat());
      await assert.rejects(
        () => chatService.listMessages(otherClient, 'chat-1', { limit: 2 }),
        (err) => err instanceof NotFoundError && err.statusCode === 404
      );

      const t2 = new Date('2026-05-01T10:02:00.000Z');
      const t1 = new Date('2026-05-01T10:01:00.000Z');
      mockChatRepo.findById.mock.mockImplementationOnce(async () => makeChat());
      mockChatRepo.listMessages.mock.mockImplementationOnce(async () => [
        { chat_id: 'chat-1', msg_id: 'm2', sender_id: provider.u_id, content: 'Hi', sent_at: t2, read_at: null },
        { chat_id: 'chat-1', msg_id: 'm1', sender_id: client.u_id, content: 'Hello', sent_at: t1, read_at: null },
      ]);

      const page1 = await chatService.listMessages(client, 'chat-1', { limit: 2 });
      assert.equal(page1.items[0].isMine, false);
      assert.equal(page1.items[1].isMine, true);
      assert.deepEqual(page1.nextCursor, t1);

      mockChatRepo.findById.mock.mockImplementationOnce(async () => makeChat());
      mockChatRepo.listMessages.mock.mockImplementationOnce(async () => [
        { chat_id: 'chat-1', msg_id: 'm0', sender_id: client.u_id, content: 'First', sent_at: t1, read_at: null },
      ]);

      const page2 = await chatService.listMessages(client, 'chat-1', { before: t1, limit: 2 });
      assert.equal(page2.nextCursor, null);
    });
  });

  describe('sendMessage & markChatRead', () => {
    it('returns 409 when counterpart account was deleted (closed chat)', async () => {
      mockChatRepo.findById.mock.mockImplementationOnce(async () =>
        makeChat({ provider_id: null, provider: null })
      );

      await assert.rejects(
        () => chatService.sendMessage(client, 'chat-1', { content: 'Hello?' }),
        (err) => err instanceof AppError && err.statusCode === 409
      );
    });

    it('creates one NEW_MESSAGE notification per unread burst, notifies again after markChatRead, and never logs content', async () => {
      const secretText = 'SUPER-SECRET-CHAT-BODY-12345';
      mockChatRepo.findById.mock.mockImplementation(async () => makeChat());

      // 1st message: no unread notification -> creates notification + attaches it
      mockChatRepo.createMessage.mock.mockImplementationOnce(async (data) => ({
        ...data,
        msg_id: 'msg-1',
        sent_at: new Date(),
        read_at: null,
      }));
      mockNotificationRepo.findUnreadByLink.mock.mockImplementationOnce(async () => null);
      mockNotificationService.notify.mock.mockImplementationOnce(async () => ({
        notification_id: 'noti-1',
      }));
      mockChatRepo.attachNotification.mock.mockImplementationOnce(async () => ({}));

      const first = await chatService.sendMessage(client, 'chat-1', { content: secretText });
      assert.equal(first.message.isMine, true);
      assert.equal(mockNotificationService.notify.mock.callCount(), 1);
      assert.equal(mockChatRepo.attachNotification.mock.callCount(), 1);
      assert.deepEqual(mockChatRepo.attachNotification.mock.calls[0].arguments, [
        { chat_id: 'chat-1', msg_id: 'msg-1' },
        'noti-1',
        fakeTx,
      ]);

      // Verify message content is NEVER passed to the logger
      for (const fn of Object.values(mockChildLogger)) {
        for (const call of fn.mock.calls) {
          assert.equal(JSON.stringify(call.arguments).includes(secretText), false);
        }
      }

      // 2nd message while unread -> skips notify and attachNotification
      mockChatRepo.createMessage.mock.mockImplementationOnce(async (data) => ({
        ...data,
        msg_id: 'msg-2',
        sent_at: new Date(),
        read_at: null,
      }));
      mockNotificationRepo.findUnreadByLink.mock.mockImplementationOnce(async () => ({
        notification_id: 'noti-1',
      }));

      await chatService.sendMessage(client, 'chat-1', { content: 'Second ping' });
      assert.equal(mockNotificationService.notify.mock.callCount(), 1);
      assert.equal(mockChatRepo.attachNotification.mock.callCount(), 1);

      // Provider marks chat read -> updates messages + marks NEW_MESSAGE notification READ
      mockChatRepo.markCounterpartRead.mock.mockImplementationOnce(async () => 2);
      mockNotificationRepo.markReadByLink.mock.mockImplementationOnce(async () => 1);

      const readRes = await chatService.markChatRead(provider, 'chat-1');
      assert.deepEqual(readRes, { updated: 2 });
      assert.deepEqual(mockChatRepo.markCounterpartRead.mock.calls[0].arguments, [
        { chat_id: 'chat-1', readerId: provider.u_id },
        fakeTx,
      ]);
      assert.deepEqual(mockNotificationRepo.markReadByLink.mock.calls[0].arguments, [
        {
          recipient_id: provider.u_id,
          type: NotificationType.NEW_MESSAGE,
          link: '/chats/chat-1',
        },
        fakeTx,
      ]);

      // 3rd message after read -> creates a fresh notification again
      mockChatRepo.createMessage.mock.mockImplementationOnce(async (data) => ({
        ...data,
        msg_id: 'msg-3',
        sent_at: new Date(),
        read_at: null,
      }));
      mockNotificationRepo.findUnreadByLink.mock.mockImplementationOnce(async () => null);
      mockNotificationService.notify.mock.mockImplementationOnce(async () => ({
        notification_id: 'noti-2',
      }));
      mockChatRepo.attachNotification.mock.mockImplementationOnce(async () => ({}));

      await chatService.sendMessage(client, 'chat-1', { content: 'After read' });
      assert.equal(mockNotificationService.notify.mock.callCount(), 2);
      assert.equal(mockChatRepo.attachNotification.mock.callCount(), 2);
    });
  });
});
