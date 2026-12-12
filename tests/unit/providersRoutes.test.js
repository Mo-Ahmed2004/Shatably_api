import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ProviderDocStatus } from '@prisma/client';
import { ADMIN_ROLES, ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockProviderService = {
  searchProviders: mock.fn(),
  getProvider: mock.fn(),
  updateMyProfile: mock.fn(),
  listDocs: mock.fn(),
  getDocFile: mock.fn(),
  uploadDocs: mock.fn(),
  deleteDoc: mock.fn(),
  changeDocStatus: mock.fn(),
};

const mockAdminService = {
  getActiveAdmin: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/providers.js', { exports: mockProviderService });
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

describe('Providers HTTP Routes (/api/v1/providers)', () => {
  const providerId = '11111111-1111-4111-8111-111111111111';
  const docId = '22222222-2222-4222-8222-222222222222';
  const adminId = '33333333-3333-4333-8333-333333333333';

  beforeEach(() => {
    Object.values(mockProviderService).forEach((fn) => fn.mock.resetCalls());
    mockAdminService.getActiveAdmin.mock.resetCalls();
  });

  it('returns 401 without cookie', async () => {
    const res = await fetch(`${baseUrl}/api/v1/providers`);
    assert.equal(res.status, 401);
  });

  it('resolves GET /api/v1/providers/me to the authenticated user id', async () => {
    mockProviderService.getProvider.mock.mockImplementationOnce(async () => ({
      provider: { u_id: providerId },
      permissions: { canEdit: true, canVerify: false, canViewDocs: false },
    }));

    const res = await fetch(`${baseUrl}/api/v1/providers/me`, {
      headers: { Cookie: authCookie(providerId, ROLES.PROVIDER) },
    });
    assert.equal(res.status, 200);
    assert.equal(mockProviderService.getProvider.mock.calls[0].arguments[1], providerId);
  });

  it('keeps static /me routes unshadowed by /:providerId and enforces provider role', async () => {
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/providers/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie(providerId, ROLES.CLIENT),
      },
      body: JSON.stringify({ description: 'New bio' }),
    });
    assert.equal(forbiddenRes.status, 403);

    mockProviderService.updateMyProfile.mock.mockImplementationOnce(async () => ({
      u_id: providerId,
      description: 'New bio',
    }));
    const okRes = await fetch(`${baseUrl}/api/v1/providers/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie(providerId, ROLES.PROVIDER),
      },
      body: JSON.stringify({ description: 'New bio' }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(mockProviderService.updateMyProfile.mock.callCount(), 1);
  });

  it('enforces admin-only access on GET /:providerId/docs and redirects 302 on /:docId/file', async () => {
    const providerRes = await fetch(`${baseUrl}/api/v1/providers/${providerId}/docs`, {
      headers: { Cookie: authCookie(providerId, ROLES.PROVIDER) },
    });
    assert.equal(providerRes.status, 403);

    mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => ({
      u_id: adminId,
      role: ADMIN_ROLES.MODERATOR,
    }));
    mockProviderService.getDocFile.mock.mockImplementationOnce(
      async () => 'https://signed.example.test/doc.pdf'
    );

    const fileRes = await fetch(
      `${baseUrl}/api/v1/providers/${providerId}/docs/${docId}/file`,
      {
        headers: { Cookie: authCookie(adminId, ROLES.ADMIN) },
        redirect: 'manual',
      }
    );
    assert.equal(fileRes.status, 302);
    assert.equal(fileRes.headers.get('location'), 'https://signed.example.test/doc.pdf');
  });

  it('validates UUID params and doc status payload', async () => {
    const badIdRes = await fetch(`${baseUrl}/api/v1/providers/not-a-uuid`, {
      headers: { Cookie: authCookie(providerId, ROLES.CLIENT) },
    });
    assert.equal(badIdRes.status, 400);

    mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => ({
      u_id: adminId,
      role: ADMIN_ROLES.MODERATOR,
    }));
    mockProviderService.changeDocStatus.mock.mockImplementationOnce(async () => ({
      u_id: providerId,
      doc_status: ProviderDocStatus.APPROVED,
    }));

    const approveRes = await fetch(`${baseUrl}/api/v1/providers/${providerId}/doc-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie(adminId, ROLES.ADMIN),
      },
      body: JSON.stringify({ status: ProviderDocStatus.APPROVED }),
    });
    assert.equal(approveRes.status, 200);
  });
});
