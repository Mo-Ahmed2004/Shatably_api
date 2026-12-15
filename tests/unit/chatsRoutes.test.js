import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockChatService = {
  listChats: mock.fn(),
  openChat: mock.fn(),
  listMessages: mock.fn(),
  sendMessage: mock.fn(),
  markChatRead: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/chats.js', { exports: mockChatService });

  const { default: app } = await import('../../src/app.js');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const clientId = '11111111-1111-4111-8111-111111111111';
const providerId = '22222222-2222-4222-8222-222222222222';
const modAdminId = '33333333-3333-4333-8333-333333333333';
const superAdminId = '44444444-4444-4444-8444-444444444444';
const chatId = '55555555-5555-4555-8555-555555555555';

const cookieFor = (sub, role) => `accessToken=${signAccessToken({ sub, role })}`;

const request = (path, { method = 'GET', cookie, body } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: {
      ...(cookie && { Cookie: cookie }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

describe('Chats HTTP Routes (/api/v1/chats)', () => {
  beforeEach(() => {
    Object.values(mockChatService).forEach((fn) => fn.mock.resetCalls());
  });

  it('returns 401 without a cookie on all 5 routes', async () => {
    const calls = [
      request('/chats'),
      request('/chats', { method: 'POST', body: { provider_id: providerId } }),
      request(`/chats/${chatId}/messages`),
      request(`/chats/${chatId}/messages`, { method: 'POST', body: { content: 'Hi' } }),
      request(`/chats/${chatId}/read`, { method: 'PATCH' }),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 401);
  });

  it('blocks admins (moderator and super admin) with 403 on all 5 routes', async () => {
    const adminCookies = [
      cookieFor(modAdminId, ROLES.ADMIN),
      cookieFor(superAdminId, ROLES.ADMIN),
    ];

    for (const cookie of adminCookies) {
      const calls = [
        request('/chats', { cookie }),
        request('/chats', { method: 'POST', cookie, body: { provider_id: providerId } }),
        request(`/chats/${chatId}/messages`, { cookie }),
        request(`/chats/${chatId}/messages`, { method: 'POST', cookie, body: { content: 'Hi' } }),
        request(`/chats/${chatId}/read`, { method: 'PATCH', cookie }),
      ];
      for (const res of await Promise.all(calls)) assert.equal(res.status, 403);
    }

    for (const fn of Object.values(mockChatService)) {
      assert.equal(fn.mock.callCount(), 0);
    }
  });

  it('returns 400 on bad UUIDs and invalid payloads', async () => {
    const clientCookie = cookieFor(clientId, ROLES.CLIENT);

    const badCalls = [
      request('/chats', { method: 'POST', cookie: clientCookie, body: {} }),
      request('/chats/not-a-uuid/messages', { cookie: clientCookie }),
      request(`/chats/${chatId}/messages?limit=500`, { cookie: clientCookie }),
      request('/chats/not-a-uuid/messages', {
        method: 'POST',
        cookie: clientCookie,
        body: { content: 'Hi' },
      }),
      request(`/chats/${chatId}/messages`, {
        method: 'POST',
        cookie: clientCookie,
        body: { content: '   ' },
      }),
      request('/chats/not-a-uuid/read', { method: 'PATCH', cookie: clientCookie }),
    ];
    for (const res of await Promise.all(badCalls)) assert.equal(res.status, 400);
  });

  it('delegates valid requests with proper status codes (201/200)', async () => {
    const clientCookie = cookieFor(clientId, ROLES.CLIENT);
    const providerCookie = cookieFor(providerId, ROLES.PROVIDER);

    mockChatService.listChats.mock.mockImplementationOnce(async () => ({ items: [] }));
    const listRes = await request('/chats', { cookie: clientCookie });
    assert.equal(listRes.status, 200);

    mockChatService.openChat.mock.mockImplementationOnce(async () => ({
      chat: { chat_id: chatId },
      created: true,
    }));
    const openNew = await request('/chats', {
      method: 'POST',
      cookie: clientCookie,
      body: { provider_id: providerId },
    });
    assert.equal(openNew.status, 201);

    mockChatService.openChat.mock.mockImplementationOnce(async () => ({
      chat: { chat_id: chatId },
      created: false,
    }));
    const openExisting = await request('/chats', {
      method: 'POST',
      cookie: providerCookie,
      body: { client_id: clientId },
    });
    assert.equal(openExisting.status, 200);

    mockChatService.listMessages.mock.mockImplementationOnce(async () => ({
      items: [],
      nextCursor: null,
    }));
    const msgsRes = await request(`/chats/${chatId}/messages`, { cookie: clientCookie });
    assert.equal(msgsRes.status, 200);

    mockChatService.sendMessage.mock.mockImplementationOnce(async () => ({
      message: { msg_id: 'm1', content: 'Hello', isMine: true },
    }));
    const sendRes = await request(`/chats/${chatId}/messages`, {
      method: 'POST',
      cookie: clientCookie,
      body: { content: 'Hello' },
    });
    assert.equal(sendRes.status, 201);

    mockChatService.markChatRead.mock.mockImplementationOnce(async () => ({ updated: 3 }));
    const readRes = await request(`/chats/${chatId}/read`, {
      method: 'PATCH',
      cookie: providerCookie,
    });
    assert.equal(readRes.status, 200);
    assert.deepEqual((await readRes.json()).data, { updated: 3 });
  });
});
