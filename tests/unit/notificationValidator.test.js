import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationStatus } from '@prisma/client';
import {
  notificationIdParams,
  listNotificationsQuery,
} from '../../src/validations/notificationValidator.js';

const validUuid = '11111111-1111-4111-8111-111111111111';

describe('notificationValidator', () => {
  describe('notificationIdParams', () => {
    it('accepts a valid UUID and rejects invalid IDs', () => {
      assert.deepEqual(notificationIdParams.parse({ notificationId: validUuid }), {
        notificationId: validUuid,
      });
      assert.equal(notificationIdParams.safeParse({ notificationId: 'not-a-uuid' }).success, false);
    });
  });

  describe('listNotificationsQuery', () => {
    it('applies pagination defaults and accepts optional status enum', () => {
      assert.deepEqual(listNotificationsQuery.parse({}), {
        page: 1,
        limit: 20,
      });

      assert.deepEqual(
        listNotificationsQuery.parse({ page: '2', limit: '50', status: NotificationStatus.UNREAD }),
        { page: 2, limit: 50, status: NotificationStatus.UNREAD }
      );

      assert.deepEqual(
        listNotificationsQuery.parse({ status: NotificationStatus.READ }),
        { page: 1, limit: 20, status: NotificationStatus.READ }
      );
    });

    it('rejects invalid status and out-of-range pagination values', () => {
      assert.equal(listNotificationsQuery.safeParse({ status: 'SEEN' }).success, false);
      assert.equal(listNotificationsQuery.safeParse({ page: 0 }).success, false);
      assert.equal(listNotificationsQuery.safeParse({ limit: 101 }).success, false);
    });
  });
});
