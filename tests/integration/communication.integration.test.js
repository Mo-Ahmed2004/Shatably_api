import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AdminRole,
  NotificationStatus,
  NotificationType,
  ProviderDocStatus,
  trade_types,
} from '@prisma/client';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET ||= 'integration-test-jwt-secret-minimum-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN ||= '15m';
process.env.REFRESH_TOKEN_EXPIRES_DAYS ||= '7';

if (!process.env.DATABASE_URL_POOLED) {
  throw new Error(
    'DATABASE_URL_POOLED is not set. Configure .env.test (or CI env) pointing to a disposable test database before running integration tests.'
  );
}

const TEST_EMAIL_DOMAIN = '@phase7.test.shatably.local';
const PASSWORD = 'Password123!';

let app;
let prisma;
let connectDB;
let disconnectDB;
let hashPassword;
let server;
let baseUrl;

const toCookieHeader = (res) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

const loginAs = async (email) => {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(res.status, 200);
  return toCookieHeader(res);
};

const api = (path, cookies, { method = 'GET', json } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Cookie: cookies,
      ...(json !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });

const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const cleanup = async () => {
  const testUser = { email: { endsWith: TEST_EMAIL_DOMAIN } };
  await prisma.chat.deleteMany({
    where: {
      OR: [{ client: { user: testUser } }, { provider: { user: testUser } }],
    },
  });
  await prisma.user.deleteMany({ where: testUser });
};

const seedUser = async (key, phone, role) =>
  prisma.user.create({
    data: {
      fname: key,
      lname: 'Phase7',
      email: `${key}${TEST_EMAIL_DOMAIN}`,
      phone_num: phone,
      password: await hashPassword(PASSWORD),
      city: 'Cairo',
      ...role,
    },
  });

const providerRole = (docStatus = ProviderDocStatus.APPROVED) => ({
  provider: {
    create: {
      description: 'Phase 7 electrician',
      doc_status: docStatus,
      trades: { create: [{ trade: trade_types.ELECTRICAL }] },
      worker: { create: { hourly_rate: 120 } },
    },
  },
});

before(async () => {
  ({ default: prisma, connectDB, disconnectDB } = await import('../../src/config/DBconnection.js'));
  ({ hashPassword } = await import('../../src/utils/password.js'));
  ({ default: app } = await import('../../src/app.js'));

  await connectDB();
  await cleanup();

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await cleanup();
  await disconnectDB();
});

describe('Phase 7 Communication (Notifications & Chats) — integration', () => {
  it('enforces chat initiation rules, burst notifications, cursor pagination, read transactions, and admin chat blackout', async () => {
    const client = await seedUser('client1', '+201070000001', { client: { create: {} } });
    const otherClient = await seedUser('client2', '+201070000002', { client: { create: {} } });
    const verifiedProvider = await seedUser(
      'prov1',
      '+201070000003',
      providerRole(ProviderDocStatus.APPROVED)
    );
    const pendingProvider = await seedUser(
      'prov2',
      '+201070000004',
      providerRole(ProviderDocStatus.PENDING)
    );
    const superAdmin = await seedUser('superadmin', '+201070000005', {
      admin: { create: { role: AdminRole.SUPER_ADMIN } },
    });

    const clientCookie = await loginAs(client.email);
    const otherClientCookie = await loginAs(otherClient.email);
    const provCookie = await loginAs(verifiedProvider.email);
    const adminCookie = await loginAs(superAdmin.email);

    // Provider profile exposes permissions.canChat
    const provProfileForClient = await api(`/providers/${verifiedProvider.u_id}`, clientCookie);
    assert.equal(provProfileForClient.status, 200);
    assert.equal((await provProfileForClient.json()).data.permissions.canChat, true);

    const provProfileForAdmin = await api(`/providers/${verifiedProvider.u_id}`, adminCookie);
    assert.equal(provProfileForAdmin.status, 200);
    assert.equal((await provProfileForAdmin.json()).data.permissions.canChat, false);

    // 1. Client opens chat with verified provider -> 201; again -> 200 with same chat_id
    const unverifiedOpen = await api('/chats', clientCookie, {
      method: 'POST',
      json: { provider_id: pendingProvider.u_id },
    });
    assert.equal(unverifiedOpen.status, 404);

    const open1 = await api('/chats', clientCookie, {
      method: 'POST',
      json: { provider_id: verifiedProvider.u_id },
    });
    assert.equal(open1.status, 201);
    const { chat } = (await open1.json()).data;

    const open2 = await api('/chats', clientCookie, {
      method: 'POST',
      json: { provider_id: verifiedProvider.u_id },
    });
    assert.equal(open2.status, 200);
    assert.equal((await open2.json()).data.chat.chat_id, chat.chat_id);

    // 2. Provider tries to open chat with unrelated client -> 403; after applying -> 201
    const unrelatedOpen = await api('/chats', provCookie, {
      method: 'POST',
      json: { client_id: otherClient.u_id },
    });
    assert.equal(unrelatedOpen.status, 403);

    const postRes = await api('/posts', otherClientCookie, {
      method: 'POST',
      json: {
        title: 'Electrical Panel Wiring',
        property_type: 'Apartment',
        location: 'Cairo',
        budget: 3000,
        trades: [{ type: trade_types.ELECTRICAL, count: 1 }],
      },
    });
    assert.equal(postRes.status, 201);
    const { post } = (await postRes.json()).data;

    const applyRes = await api(`/posts/${post.post_id}/applications`, provCookie, {
      method: 'POST',
      json: {
        bid: 2500,
        start_date: inDays(3),
        duration: '3 days',
        milestones: [{ title: 'Install panel', amount: 2500, due_date: inDays(6) }],
      },
    });
    assert.equal(applyRes.status, 201);

    const relatedOpen = await api('/chats', provCookie, {
      method: 'POST',
      json: { client_id: otherClient.u_id },
    });
    assert.equal(relatedOpen.status, 201);

    // 3. Messages: client sends 3 -> provider has exactly 1 unread NEW_MESSAGE
    for (const content of ['Msg 1', 'Msg 2', 'Msg 3']) {
      const sendRes = await api(`/chats/${chat.chat_id}/messages`, clientCookie, {
        method: 'POST',
        json: { content },
      });
      assert.equal(sendRes.status, 201);
      assert.equal((await sendRes.json()).data.message.isMine, true);
    }

    const unreadNotisBefore = await prisma.notification.findMany({
      where: {
        recipient_id: verifiedProvider.u_id,
        type: NotificationType.NEW_MESSAGE,
        status: NotificationStatus.UNREAD,
      },
    });
    assert.equal(unreadNotisBefore.length, 1);

    // Provider lists chats and messages (isMine: false, cursor pagination)
    const listChatsRes = await api('/chats', provCookie);
    assert.equal(listChatsRes.status, 200);
    const chatSummaries = (await listChatsRes.json()).data.items;
    const summary = chatSummaries.find((c) => c.chat_id === chat.chat_id);
    assert.equal(summary.unreadCount, 3);
    assert.equal(summary.lastMessage.content, 'Msg 3');
    assert.equal(summary.lastMessage.isMine, false);

    const page1Res = await api(`/chats/${chat.chat_id}/messages?limit=2`, provCookie);
    assert.equal(page1Res.status, 200);
    const page1 = (await page1Res.json()).data;
    assert.equal(page1.items.length, 2);
    assert.equal(page1.items[0].isMine, false);
    assert.ok(page1.nextCursor);

    const page2Res = await api(
      `/chats/${chat.chat_id}/messages?limit=2&before=${encodeURIComponent(page1.nextCursor)}`,
      provCookie
    );
    assert.equal(page2Res.status, 200);
    const page2 = (await page2Res.json()).data;
    assert.equal(page2.items.length, 1);
    assert.equal(page2.nextCursor, null);

    // Non-participant cannot read messages
    const intruderRes = await api(`/chats/${chat.chat_id}/messages`, otherClientCookie);
    assert.equal(intruderRes.status, 404);

    // Provider marks chat read -> read_at set & NEW_MESSAGE notification READ
    const readRes = await api(`/chats/${chat.chat_id}/read`, provCookie, { method: 'PATCH' });
    assert.equal(readRes.status, 200);
    assert.equal((await readRes.json()).data.updated, 3);

    const unreadMsgsAfter = await prisma.message.count({
      where: { chat_id: chat.chat_id, read_at: null },
    });
    assert.equal(unreadMsgsAfter, 0);

    const unreadNotisAfter = await prisma.notification.count({
      where: {
        recipient_id: verifiedProvider.u_id,
        type: NotificationType.NEW_MESSAGE,
        status: NotificationStatus.UNREAD,
      },
    });
    assert.equal(unreadNotisAfter, 0);

    // 4. Super admin is blocked with 403 on every chat route
    assert.equal((await api('/chats', adminCookie)).status, 403);
    assert.equal(
      (await api('/chats', adminCookie, { method: 'POST', json: { provider_id: verifiedProvider.u_id } })).status,
      403
    );
    assert.equal((await api(`/chats/${chat.chat_id}/messages`, adminCookie)).status, 403);
    assert.equal(
      (await api(`/chats/${chat.chat_id}/messages`, adminCookie, { method: 'POST', json: { content: 'hi' } })).status,
      403
    );
    assert.equal((await api(`/chats/${chat.chat_id}/read`, adminCookie, { method: 'PATCH' })).status, 403);

    // 5. Notifications endpoints: unread-count matches DB, listMine, markRead own vs foreign
    const sendAgain = await api(`/chats/${chat.chat_id}/messages`, clientCookie, {
      method: 'POST',
      json: { content: 'Msg 4 after read' },
    });
    assert.equal(sendAgain.status, 201);

    const countRes = await api('/notifications/unread-count', provCookie);
    assert.equal(countRes.status, 200);
    const dbUnread = await prisma.notification.count({
      where: { recipient_id: verifiedProvider.u_id, status: NotificationStatus.UNREAD },
    });
    assert.equal((await countRes.json()).data.count, dbUnread);
    assert.equal(dbUnread, 1);

    const listNotisRes = await api('/notifications?status=UNREAD', provCookie);
    assert.equal(listNotisRes.status, 200);
    const { items: unreadItems } = (await listNotisRes.json()).data;
    assert.equal(unreadItems.length, 1);

    const notiId = unreadItems[0].notification_id;

    // Another user cannot mark provider's notification as read -> 404
    const foreignMark = await api(`/notifications/${notiId}/read`, clientCookie, { method: 'PATCH' });
    assert.equal(foreignMark.status, 404);

    // Owner marks notification as read -> 200 and unread-count drops to 0
    const ownMark = await api(`/notifications/${notiId}/read`, provCookie, { method: 'PATCH' });
    assert.equal(ownMark.status, 200);

    const countAfter = await api('/notifications/unread-count', provCookie);
    assert.equal(countAfter.status, 200);
    assert.equal((await countAfter.json()).data.count, 0);
  });
});
