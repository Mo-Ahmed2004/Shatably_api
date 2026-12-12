import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ApplicationStatus } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockApplicationService = {
  apply: mock.fn(),
  listApplications: mock.fn(),
  getApplication: mock.fn(),
  updateApplication: mock.fn(),
  changeStatus: mock.fn(),
  // used by the (real) posts service for the post-details screen
  formatApplication: mock.fn((app) => app),
  presentApplication: mock.fn((viewer, app) => app),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/applications.js', { exports: mockApplicationService });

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
const adminId = '33333333-3333-4333-8333-333333333333';
const postId = '44444444-4444-4444-8444-444444444444';
const appId = '55555555-5555-4555-8555-555555555555';

const cookieFor = (role) => {
  const sub = { [ROLES.CLIENT]: clientId, [ROLES.PROVIDER]: providerId, [ROLES.ADMIN]: adminId }[role];
  return `accessToken=${signAccessToken({ sub, role })}`;
};

const request = (path, { method = 'GET', role, body } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: {
      ...(role && { Cookie: cookieFor(role) }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const validApplication = {
  bid: 1500,
  start_date: inDays(7),
  duration: '3 weeks',
  milestones: [
    { title: 'Pipes', amount: 1000, due_date: inDays(10) },
    { title: 'Finish', amount: 500, due_date: inDays(20) },
  ],
};

describe('Applications HTTP Routes (/api/v1/applications + POST /posts/:postId/applications)', () => {
  beforeEach(() => {
    Object.values(mockApplicationService).forEach((fn) => fn.mock.resetCalls());
  });

  it('returns 401 without a cookie on every endpoint', async () => {
    const calls = [
      request(`/posts/${postId}/applications`, { method: 'POST', body: validApplication }),
      request('/applications'),
      request(`/applications/${appId}`),
      request(`/applications/${appId}`, { method: 'PATCH', body: { message: 'x' } }),
      request(`/applications/${appId}/status`, { method: 'PATCH', body: { status: 'WITHDRAWN' } }),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 401);
  });

  describe('POST /posts/:postId/applications', () => {
    it('is provider-only (403 for clients and admins)', async () => {
      for (const role of [ROLES.CLIENT, ROLES.ADMIN]) {
        const res = await request(`/posts/${postId}/applications`, { method: 'POST', role, body: validApplication });
        assert.equal(res.status, 403);
      }
      assert.equal(mockApplicationService.apply.mock.callCount(), 0);
    });

    it('validates params and body (400) before reaching the service', async () => {
      const badId = await request('/posts/nope/applications', {
        method: 'POST',
        role: ROLES.PROVIDER,
        body: validApplication,
      });
      assert.equal(badId.status, 400);

      const badSum = await request(`/posts/${postId}/applications`, {
        method: 'POST',
        role: ROLES.PROVIDER,
        body: { ...validApplication, bid: 9999 },
      });
      assert.equal(badSum.status, 400);
      assert.match(await badSum.text(), /Milestone amounts must add up to the bid/);
      assert.equal(mockApplicationService.apply.mock.callCount(), 0);
    });

    it('returns 201 and passes viewer, postId and coerced body to the service', async () => {
      mockApplicationService.apply.mock.mockImplementationOnce(async () => ({ app_id: appId }));

      const res = await request(`/posts/${postId}/applications`, {
        method: 'POST',
        role: ROLES.PROVIDER,
        body: validApplication,
      });
      assert.equal(res.status, 201);
      assert.equal((await res.json()).data.application.app_id, appId);

      const [viewer, id, body] = mockApplicationService.apply.mock.calls[0].arguments;
      assert.deepEqual(viewer, { u_id: providerId, role: ROLES.PROVIDER });
      assert.equal(id, postId);
      assert.ok(body.start_date instanceof Date);
    });
  });

  describe('/applications', () => {
    it('lists for any role and validates filters', async () => {
      mockApplicationService.listApplications.mock.mockImplementationOnce(async () => ({
        items: [],
        meta: { page: 1, limit: 20, total: 0, pages: 0 },
      }));
      const ok = await request(`/applications?status=${ApplicationStatus.PENDING}`, { role: ROLES.CLIENT });
      assert.equal(ok.status, 200);
      assert.equal(mockApplicationService.listApplications.mock.calls[0].arguments[1].status, ApplicationStatus.PENDING);

      const bad = await request('/applications?status=OPEN', { role: ROLES.CLIENT });
      assert.equal(bad.status, 400);
    });

    it('GET /:appId validates the UUID and returns the service data', async () => {
      assert.equal((await request('/applications/nope', { role: ROLES.ADMIN })).status, 400);

      mockApplicationService.getApplication.mock.mockImplementationOnce(async () => ({
        application: { app_id: appId },
        permissions: {},
      }));
      const res = await request(`/applications/${appId}`, { role: ROLES.ADMIN });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).data.application.app_id, appId);
    });

    it('PATCH /:appId is provider-only and rejects an empty body', async () => {
      const clientRes = await request(`/applications/${appId}`, {
        method: 'PATCH',
        role: ROLES.CLIENT,
        body: { message: 'x' },
      });
      assert.equal(clientRes.status, 403);

      const empty = await request(`/applications/${appId}`, { method: 'PATCH', role: ROLES.PROVIDER, body: {} });
      assert.equal(empty.status, 400);

      mockApplicationService.updateApplication.mock.mockImplementationOnce(async () => ({ app_id: appId }));
      const ok = await request(`/applications/${appId}`, {
        method: 'PATCH',
        role: ROLES.PROVIDER,
        body: { message: 'Updated' },
      });
      assert.equal(ok.status, 200);
    });

    it('PATCH /:appId/status is open to every role and validates the status', async () => {
      const bad = await request(`/applications/${appId}/status`, {
        method: 'PATCH',
        role: ROLES.CLIENT,
        body: { status: 'CANCELLED' },
      });
      assert.equal(bad.status, 400);

      for (const role of [ROLES.CLIENT, ROLES.PROVIDER, ROLES.ADMIN]) {
        mockApplicationService.changeStatus.mock.mockImplementationOnce(async () => ({ app_id: appId }));
        const res = await request(`/applications/${appId}/status`, {
          method: 'PATCH',
          role,
          body: { status: ApplicationStatus.REJECTED, reason: 'Budget' },
        });
        assert.equal(res.status, 200);
      }
      assert.deepEqual(mockApplicationService.changeStatus.mock.calls[0].arguments.slice(1), [
        appId,
        { status: ApplicationStatus.REJECTED, reason: 'Budget' },
      ]);
    });
  });
});
