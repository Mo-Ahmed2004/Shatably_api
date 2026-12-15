import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationStatus, NotificationType } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';
import { NotFoundError } from '../../src/utils/customError.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockNotificationRepo = {
  create: mock.fn(),
  attach: mock.fn(),
  listForRecipient: mock.fn(),
  countUnread: mock.fn(),
  markRead: mock.fn(),
};

let notificationService;

before(async () => {
  mock.module('../../src/repositories/notifications.js', { exports: mockNotificationRepo });
  notificationService = await import('../../src/services/notifications.js');
});

describe('services/notifications', () => {
  beforeEach(() => {
    Object.values(mockNotificationRepo).forEach((fn) => fn.mock.resetCalls());
  });

  it('notify creates with recipient_id, passes db through, and skips attach when attachTo is omitted', async () => {
    const fakeTx = { name: 'tx' };
    mockNotificationRepo.create.mock.mockImplementationOnce(async (data) => ({
      notification_id: 'noti-1',
      ...data,
    }));

    const result = await notificationService.notify(
      {
        recipientId: 'user-1',
        type: NotificationType.NEW_APPLICATION,
        message: 'New application received',
        link: '/posts/p-1',
      },
      fakeTx
    );

    assert.equal(result.notification_id, 'noti-1');
    assert.equal(mockNotificationRepo.create.mock.callCount(), 1);
    assert.deepEqual(mockNotificationRepo.create.mock.calls[0].arguments, [
      {
        recipient_id: 'user-1',
        type: NotificationType.NEW_APPLICATION,
        message: 'New application received',
        link: '/posts/p-1',
      },
      fakeTx,
    ]);
    assert.equal(mockNotificationRepo.attach.mock.callCount(), 0);
  });

  it('notify calls attach with notification_id and db when attachTo is provided', async () => {
    const fakeTx = { name: 'tx' };
    mockNotificationRepo.create.mock.mockImplementationOnce(async () => ({
      notification_id: 'noti-2',
    }));
    mockNotificationRepo.attach.mock.mockImplementationOnce(async () => ({}));

    const attachTo = { model: 'jobApplication', id: 'app-1' };
    await notificationService.notify(
      {
        recipientId: 'user-2',
        type: NotificationType.APPLICATION_STATUS,
        message: 'Application accepted',
        attachTo,
      },
      fakeTx
    );

    assert.equal(mockNotificationRepo.attach.mock.callCount(), 1);
    assert.deepEqual(mockNotificationRepo.attach.mock.calls[0].arguments, [
      attachTo,
      'noti-2',
      fakeTx,
    ]);
  });

  it('notifyMany creates N notifications with the same db handle', async () => {
    const fakeTx = { name: 'tx' };
    let seq = 0;
    mockNotificationRepo.create.mock.mockImplementation(async (data) => ({
      notification_id: `noti-${++seq}`,
      ...data,
    }));

    const list = [
      { recipientId: 'u-1', type: NotificationType.POST_STATUS, message: 'Post cancelled' },
      { recipientId: 'u-2', type: NotificationType.POST_STATUS, message: 'Post cancelled' },
      { recipientId: 'u-3', type: NotificationType.POST_STATUS, message: 'Post cancelled' },
    ];

    const results = await notificationService.notifyMany(list, fakeTx);
    assert.equal(results.length, 3);
    assert.equal(mockNotificationRepo.create.mock.callCount(), 3);
    for (const call of mockNotificationRepo.create.mock.calls) {
      assert.equal(call.arguments[1], fakeTx);
    }
  });

  it('listMine scopes strictly to viewer.u_id and returns paginated items and meta', async () => {
    const viewer = { u_id: 'user-1', role: ROLES.ADMIN };
    const items = [{ notification_id: 'noti-1', status: NotificationStatus.UNREAD }];
    mockNotificationRepo.listForRecipient.mock.mockImplementationOnce(async () => ({
      items,
      total: 1,
    }));

    const res = await notificationService.listMine(viewer, {
      status: NotificationStatus.UNREAD,
      page: 1,
      limit: 20,
    });

    assert.deepEqual(res, {
      items,
      meta: { page: 1, limit: 20, total: 1, pages: 1 },
    });
    assert.deepEqual(mockNotificationRepo.listForRecipient.mock.calls[0].arguments[0], {
      recipient_id: 'user-1',
      status: NotificationStatus.UNREAD,
      page: 1,
      limit: 20,
    });
  });

  it('unreadCount returns count scoped to viewer.u_id', async () => {
    const viewer = { u_id: 'user-1', role: ROLES.CLIENT };
    mockNotificationRepo.countUnread.mock.mockImplementationOnce(async () => 4);

    const res = await notificationService.unreadCount(viewer);
    assert.deepEqual(res, { count: 4 });
    assert.deepEqual(mockNotificationRepo.countUnread.mock.calls[0].arguments, ['user-1']);
  });

  it('markRead marks own notification as READ and throws 404 for missing or foreign notification', async () => {
    const viewer = { u_id: 'user-1', role: ROLES.CLIENT };
    mockNotificationRepo.markRead.mock.mockImplementationOnce(async () => 1);

    const ok = await notificationService.markRead(viewer, 'noti-1');
    assert.deepEqual(ok, { notification_id: 'noti-1', status: NotificationStatus.READ });
    assert.deepEqual(mockNotificationRepo.markRead.mock.calls[0].arguments, ['noti-1', 'user-1']);

    mockNotificationRepo.markRead.mock.mockImplementationOnce(async () => 0);
    await assert.rejects(
      () => notificationService.markRead(viewer, 'someone-elses-noti'),
      (err) => err instanceof NotFoundError && err.statusCode === 404
    );
  });
});
