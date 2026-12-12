import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationType } from '@prisma/client';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockNotificationRepo = {
  create: mock.fn(),
  attach: mock.fn(),
};

let notificationService;

before(async () => {
  mock.module('../../src/repositories/notifications.js', { exports: mockNotificationRepo });
  notificationService = await import('../../src/services/notifications.js');
});

describe('services/notifications', () => {
  beforeEach(() => {
    mockNotificationRepo.create.mock.resetCalls();
    mockNotificationRepo.attach.mock.resetCalls();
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
});
