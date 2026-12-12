import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { InvitationStatus } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockInvitationService = {
  invite: mock.fn(),
  listInvitations: mock.fn(),
  decline: mock.fn(),
  cancel: mock.fn(),
  // used by the (real) posts service for the post-details screen
  formatInvitation: mock.fn((inv) => inv),
  presentInvitation: mock.fn((viewer, inv) => inv),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/invitations.js', { exports: mockInvitationService });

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
const invId = '66666666-6666-4666-8666-666666666666';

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

describe('Invitations HTTP Routes (/api/v1/invitations + POST /posts/:postId/invitations)', () => {
  beforeEach(() => {
    Object.values(mockInvitationService).forEach((fn) => fn.mock.resetCalls());
  });

  it('returns 401 without a cookie on every endpoint', async () => {
    const calls = [
      request(`/posts/${postId}/invitations`, { method: 'POST', body: { provider_id: providerId } }),
      request('/invitations'),
      request(`/invitations/${invId}/status`, { method: 'PATCH', body: { status: 'DECLINED' } }),
      request(`/invitations/${invId}`, { method: 'DELETE' }),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 401);
  });

  describe('POST /posts/:postId/invitations', () => {
    it('is client-only (403 for providers and admins)', async () => {
      for (const role of [ROLES.PROVIDER, ROLES.ADMIN]) {
        const res = await request(`/posts/${postId}/invitations`, {
          method: 'POST',
          role,
          body: { provider_id: providerId },
        });
        assert.equal(res.status, 403);
      }
    });

    it('validates the provider_id (400)', async () => {
      const res = await request(`/posts/${postId}/invitations`, {
        method: 'POST',
        role: ROLES.CLIENT,
        body: { provider_id: 'prov-1' },
      });
      assert.equal(res.status, 400);
      assert.equal(mockInvitationService.invite.mock.callCount(), 0);
    });

    it('returns 201 and passes viewer, postId and body to the service', async () => {
      mockInvitationService.invite.mock.mockImplementationOnce(async () => ({ inv_id: invId }));
      const res = await request(`/posts/${postId}/invitations`, {
        method: 'POST',
        role: ROLES.CLIENT,
        body: { provider_id: providerId, message: 'Join us' },
      });
      assert.equal(res.status, 201);
      assert.equal((await res.json()).data.invitation.inv_id, invId);
      assert.deepEqual(mockInvitationService.invite.mock.calls[0].arguments.slice(1), [
        postId,
        { provider_id: providerId, message: 'Join us' },
      ]);
    });
  });

  describe('/invitations', () => {
    it('lists for any role and validates filters', async () => {
      mockInvitationService.listInvitations.mock.mockImplementationOnce(async () => ({
        items: [],
        meta: { page: 1, limit: 20, total: 0, pages: 0 },
      }));
      assert.equal((await request('/invitations', { role: ROLES.PROVIDER })).status, 200);
      assert.equal((await request('/invitations?postId=x', { role: ROLES.PROVIDER })).status, 400);
    });

    it('PATCH /:invId/status is provider-only and validates the body', async () => {
      const clientRes = await request(`/invitations/${invId}/status`, {
        method: 'PATCH',
        role: ROLES.CLIENT,
        body: { status: InvitationStatus.DECLINED },
      });
      assert.equal(clientRes.status, 403);

      const bad = await request(`/invitations/${invId}/status`, {
        method: 'PATCH',
        role: ROLES.PROVIDER,
        body: { status: 'CANCELLED' },
      });
      assert.equal(bad.status, 400);

      mockInvitationService.decline.mock.mockImplementationOnce(async () => ({ inv_id: invId }));
      const ok = await request(`/invitations/${invId}/status`, {
        method: 'PATCH',
        role: ROLES.PROVIDER,
        body: { status: InvitationStatus.DECLINED, reason: 'Busy' },
      });
      assert.equal(ok.status, 200);
    });

    it('DELETE /:invId is client-only, validates the UUID and returns 204', async () => {
      assert.equal((await request(`/invitations/${invId}`, { method: 'DELETE', role: ROLES.PROVIDER })).status, 403);
      assert.equal((await request('/invitations/nope', { method: 'DELETE', role: ROLES.CLIENT })).status, 400);

      mockInvitationService.cancel.mock.mockImplementationOnce(async () => undefined);
      const res = await request(`/invitations/${invId}`, { method: 'DELETE', role: ROLES.CLIENT });
      assert.equal(res.status, 204);
      assert.deepEqual(mockInvitationService.cancel.mock.calls[0].arguments.slice(1), [invId]);
    });
  });
});
