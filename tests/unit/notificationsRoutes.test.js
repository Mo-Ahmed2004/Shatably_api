import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { NotificationStatus } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockNotificationService = {
  listMine: mock.fn(),
  unreadCount: mock.fn(),
  markRead: mock.fn(),
  notify: mock.fn(),
  notifyMany: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/notifications.js', { exports: mockNotificationService });

  const { default: app } = await import('../../src/app.js');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const userId = '11111111-1111-4111-8111-111111111111';
const notiId = '66666666-6666-4666-8666-666666666666';

const cookieFor = (role) => `accessToken=${signAccessToken({ sub: userId, role })}`;

const request = (path, { method = 'GET', role } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: role ? { Cookie: cookieFor(role) } : {},
  });

describe('Notifications HTTP Routes (/api/v1/notifications)', () => {
  beforeEach(() => {
    Object.values(mockNotificationService).forEach((fn) => fn.mock.resetCalls());
  });

  it('returns 401 without a cookie on all notification routes', async () => {
    const calls = [
      request('/notifications'),
      request('/notifications/unread-count'),
      request(`/notifications/${notiId}/read`, { method: 'PATCH' }),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 401);
  });

  it('routes /unread-count cleanly without being captured by /:notificationId for every role', async () => {
    for (const role of [ROLES.CLIENT, ROLES.PROVIDER, ROLES.ADMIN]) {
      mockNotificationService.unreadCount.mock.mockImplementationOnce(async () => ({ count: 2 }));
      const res = await request('/notifications/unread-count', { role });
      assert.equal(res.status, 200);
      assert.deepEqual((await res.json()).data, { count: 2 });
    }
    assert.equal(mockNotificationService.unreadCount.mock.callCount(), 3);
    assert.equal(mockNotificationService.markRead.mock.callCount(), 0);
  });

  it('validates query status and notificationId UUID (400) and delegates valid calls', async () => {
    const badStatus = await request('/notifications?status=INVALID', { role: ROLES.CLIENT });
    assert.equal(badStatus.status, 400);

    const badId = await request('/notifications/not-a-uuid/read', {
      method: 'PATCH',
      role: ROLES.CLIENT,
    });
    assert.equal(badId.status, 400);

    mockNotificationService.listMine.mock.mockImplementationOnce(async () => ({
      items: [],
      meta: { page: 1, limit: 20, total: 0, pages: 0 },
    }));
    const listRes = await request('/notifications?status=UNREAD', { role: ROLES.PROVIDER });
    assert.equal(listRes.status, 200);

    mockNotificationService.markRead.mock.mockImplementationOnce(async () => ({
      notification_id: notiId,
      status: NotificationStatus.READ,
    }));
    const readRes = await request(`/notifications/${notiId}/read`, {
      method: 'PATCH',
      role: ROLES.ADMIN,
    });
    assert.equal(readRes.status, 200);
    assert.deepEqual((await readRes.json()).data, {
      notification_id: notiId,
      status: NotificationStatus.READ,
    });
  });
});
