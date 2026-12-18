import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { UserStatus } from '@prisma/client';
import { ADMIN_ROLES, ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockUserService = {
  updateMe: mock.fn(),
  deleteMe: mock.fn(),
  listUsers: mock.fn(),
  getUser: mock.fn(),
  changeStatus: mock.fn(),
};

const mockAdminService = {
  getActiveAdmin: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/users.js', { exports: mockUserService });
  mock.module('../../src/services/admins.js', { exports: mockAdminService });

  const { default: app } = await import('../../src/app.js');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const authCookie = (sub, role) => `accessToken=${signAccessToken({ sub, role })}`;

describe('Users HTTP Routes (/api/v1/users)', () => {
  const validUuid = '11111111-1111-4111-8111-111111111111';

  beforeEach(() => {
    Object.values(mockUserService).forEach((fn) => fn.mock.resetCalls());
    mockAdminService.getActiveAdmin.mock.resetCalls();
  });

  it('returns 401 when no auth cookie is provided', async () => {
    const res = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fname: 'Ahmed' }),
    });
    assert.equal(res.status, 401);
  });

  it('returns 403 when a client requests admin GET /api/v1/users', async () => {
    const res = await fetch(`${baseUrl}/api/v1/users`, {
      headers: { Cookie: authCookie(validUuid, ROLES.CLIENT) },
    });
    assert.equal(res.status, 403);
    assert.equal(mockUserService.listUsers.mock.callCount(), 0);
  });

  it('allows an active moderator through requireAdminRole() on GET /api/v1/users', async () => {
    mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => ({
      u_id: validUuid,
      role: ADMIN_ROLES.MODERATOR,
    }));
    mockUserService.listUsers.mock.mockImplementationOnce(async () => ({
      items: [],
      meta: { page: 1, limit: 20, total: 0, pages: 0 },
    }));

    const res = await fetch(`${baseUrl}/api/v1/users?page=1&limit=10`, {
      headers: { Cookie: authCookie(validUuid, ROLES.ADMIN) },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'success');
    assert.equal(mockUserService.listUsers.mock.callCount(), 1);
  });

  it('returns 400 for invalid UUID on GET /api/v1/users/:userId', async () => {
    mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => ({
      u_id: validUuid,
      role: ADMIN_ROLES.SUPER_ADMIN,
    }));

    const res = await fetch(`${baseUrl}/api/v1/users/not-a-uuid`, {
      headers: { Cookie: authCookie(validUuid, ROLES.ADMIN) },
    });
    assert.equal(res.status, 400);
    assert.equal(mockUserService.getUser.mock.callCount(), 0);
  });

  it('delegates PATCH /api/v1/users/me and rejects empty body with 400', async () => {
    const badRes = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie(validUuid, ROLES.CLIENT),
      },
      body: JSON.stringify({}),
    });
    assert.equal(badRes.status, 400);

    mockUserService.updateMe.mock.mockImplementationOnce(async () => ({
      u_id: validUuid,
      fname: 'Omar',
      role: ROLES.CLIENT,
    }));
    const okRes = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie(validUuid, ROLES.CLIENT),
      },
      body: JSON.stringify({ fname: 'Omar' }),
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.data.user.fname, 'Omar');
  });

  describe('DELETE /api/v1/users/me', () => {
    it('returns 401 when unauthenticated', async () => {
      const res = await fetch(`${baseUrl}/api/v1/users/me`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'Password123!' }),
      });
      assert.equal(res.status, 401);
      assert.equal(mockUserService.deleteMe.mock.callCount(), 0);
    });

    it('returns 403 when an admin attempts to delete their account via /users/me', async () => {
      const res = await fetch(`${baseUrl}/api/v1/users/me`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: authCookie(validUuid, ROLES.ADMIN),
        },
        body: JSON.stringify({ password: 'Password123!' }),
      });
      assert.equal(res.status, 403);
      assert.equal(mockUserService.deleteMe.mock.callCount(), 0);
    });

    it('returns 400 when password is missing', async () => {
      const res = await fetch(`${baseUrl}/api/v1/users/me`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: authCookie(validUuid, ROLES.CLIENT),
        },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 400);
      assert.equal(mockUserService.deleteMe.mock.callCount(), 0);
    });

    it('delegates to deleteMe for client and provider, clears auth cookies, and returns 204', async () => {
      for (const role of [ROLES.CLIENT, ROLES.PROVIDER]) {
        mockUserService.deleteMe.mock.mockImplementationOnce(async () => undefined);

        const res = await fetch(`${baseUrl}/api/v1/users/me`, {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            Cookie: authCookie(validUuid, role),
          },
          body: JSON.stringify({ password: 'Password123!' }),
        });

        assert.equal(res.status, 204);
        const setCookies = res.headers.getSetCookie().join('; ');
        assert.match(setCookies, /accessToken=;/);
        assert.match(setCookies, /refreshToken=;/);
      }

      assert.equal(mockUserService.deleteMe.mock.callCount(), 2);
      assert.deepEqual(mockUserService.deleteMe.mock.calls[0].arguments, [
        { u_id: validUuid, role: ROLES.CLIENT },
        { password: 'Password123!' },
      ]);
      assert.deepEqual(mockUserService.deleteMe.mock.calls[1].arguments, [
        { u_id: validUuid, role: ROLES.PROVIDER },
        { password: 'Password123!' },
      ]);
    });
  });

  it('delegates PATCH /api/v1/users/:userId/status for active admin', async () => {
    const targetId = '22222222-2222-4222-8222-222222222222';
    mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => ({
      u_id: validUuid,
      role: ADMIN_ROLES.SUPER_ADMIN,
    }));
    mockUserService.changeStatus.mock.mockImplementationOnce(async () => ({
      u_id: targetId,
      status: UserStatus.SUSPENDED,
      role: ROLES.CLIENT,
    }));

    const res = await fetch(`${baseUrl}/api/v1/users/${targetId}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie(validUuid, ROLES.ADMIN),
      },
      body: JSON.stringify({ status: UserStatus.SUSPENDED }),
    });
    assert.equal(res.status, 200);
    assert.equal(mockUserService.changeStatus.mock.callCount(), 1);
  });
});
