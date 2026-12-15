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

const mockPortfolioService = {
  formatPortfolioItem: mock.fn(),
  listPortfolio: mock.fn(),
  createItem: mock.fn(),
  updateItem: mock.fn(),
  deleteItem: mock.fn(),
  addImages: mock.fn(),
  deleteImage: mock.fn(),
};

const mockAdminService = {
  getActiveAdmin: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/providers.js', { exports: mockProviderService });
  mock.module('../../src/services/portfolio.js', { exports: mockPortfolioService });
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
    Object.values(mockPortfolioService).forEach((fn) => fn.mock.resetCalls());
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

  describe('portfolio', () => {
    const pid = '44444444-4444-4444-8444-444444444444';
    const imageId = '55555555-5555-4555-8555-555555555555';
    const contractId = '66666666-6666-4666-8666-666666666666';
    const itemPath = `/me/portfolio/${pid}`;

    const request = (path, { method = 'GET', role, json, formData } = {}) =>
      fetch(`${baseUrl}/api/v1/providers${path}`, {
        method,
        headers: {
          ...(role && { Cookie: authCookie(providerId, role) }),
          ...(json && { 'Content-Type': 'application/json' }),
        },
        body: formData ?? (json && JSON.stringify(json)),
      });

    const imageForm = (fields = {}, { count = 1, type = 'image/png' } = {}) => {
      const form = new FormData();
      Object.entries(fields).forEach(([key, value]) => form.append(key, value));
      for (let i = 0; i < count; i += 1) {
        form.append('images', new Blob(['img'], { type }), `${i}.png`);
      }
      return form;
    };

    it('returns 401 without a cookie and 403 for non-providers on every write', async () => {
      const writes = [
        ['/me/portfolio', { method: 'POST', json: { contract_id: contractId, title: 'Kitchen' } }],
        [itemPath, { method: 'PATCH', json: { title: 'New' } }],
        [itemPath, { method: 'DELETE' }],
        [`${itemPath}/images`, { method: 'POST' }],
        [`${itemPath}/images/${imageId}`, { method: 'DELETE' }],
      ];
      for (const [path, options] of writes) {
        assert.equal((await request(path, options)).status, 401);
        for (const role of [ROLES.CLIENT, ROLES.ADMIN]) {
          assert.equal((await request(path, { ...options, role })).status, 403);
        }
      }
      assert.equal((await request(`/${providerId}/portfolio`)).status, 401);
    });

    it('GET /me/portfolio resolves to the viewer and any role can list a provider', async () => {
      mockPortfolioService.listPortfolio.mock.mockImplementation(async () => [{ pid }]);

      const own = await request('/me/portfolio', { role: ROLES.PROVIDER });
      assert.equal(own.status, 200);
      assert.deepEqual(await own.json(), { status: 'success', data: { items: [{ pid }] } });
      assert.equal(mockPortfolioService.listPortfolio.mock.calls[0].arguments[1], providerId);

      const other = await request(`/${docId}/portfolio`, { role: ROLES.CLIENT });
      assert.equal(other.status, 200);
      assert.equal(mockPortfolioService.listPortfolio.mock.calls[1].arguments[1], docId);
      assert.equal((await request('/bad-id/portfolio', { role: ROLES.CLIENT })).status, 400);
    });

    it('POST /me/portfolio parses multipart fields and images, and validates them', async () => {
      mockPortfolioService.createItem.mock.mockImplementationOnce(async () => ({ pid }));
      const post = (formData) =>
        request('/me/portfolio', { method: 'POST', role: ROLES.PROVIDER, formData });
      const fields = { contract_id: contractId, title: ' Kitchen ' };

      const res = await post(imageForm(fields, { count: 2 }));
      assert.equal(res.status, 201);
      const [, body, files] = mockPortfolioService.createItem.mock.calls[0].arguments;
      assert.deepEqual(body, { contract_id: contractId, title: 'Kitchen' });
      assert.equal(files.length, 2);

      assert.equal((await post(imageForm({ contract_id: contractId }))).status, 400);
      assert.equal((await post(imageForm(fields, { type: 'text/plain' }))).status, 400);
      assert.equal((await post(imageForm(fields, { count: 11 }))).status, 400);
      assert.equal(mockPortfolioService.createItem.mock.callCount(), 1);
    });

    it('PATCH and DELETE /me/portfolio/:pid validate and delegate', async () => {
      const role = ROLES.PROVIDER;
      assert.equal((await request(itemPath, { method: 'PATCH', role, json: {} })).status, 400);
      assert.equal((await request('/me/portfolio/bad', { method: 'DELETE', role })).status, 400);

      mockPortfolioService.updateItem.mock.mockImplementationOnce(async () => ({ title: 'New' }));
      const patched = await request(itemPath, { method: 'PATCH', role, json: { title: 'New' } });
      assert.equal(patched.status, 200);
      assert.equal((await patched.json()).data.item.title, 'New');

      assert.equal((await request(itemPath, { method: 'DELETE', role })).status, 204);
      assert.equal(mockPortfolioService.deleteItem.mock.calls[0].arguments[1], pid);
    });

    it('POST and DELETE /me/portfolio/:pid/images validate and delegate', async () => {
      const path = `${itemPath}/images`;
      const role = ROLES.PROVIDER;

      mockPortfolioService.addImages.mock.mockImplementationOnce(async () => ({ pid }));
      const added = await request(path, { method: 'POST', role, formData: imageForm() });
      assert.equal(added.status, 201);
      const [, itemId, files] = mockPortfolioService.addImages.mock.calls[0].arguments;
      assert.equal(itemId, pid);
      assert.equal(files.length, 1);

      assert.equal((await request(`${path}/bad`, { method: 'DELETE', role })).status, 400);
      assert.equal((await request(`${path}/${imageId}`, { method: 'DELETE', role })).status, 204);
      assert.deepEqual(mockPortfolioService.deleteImage.mock.calls[0].arguments.slice(1), [
        pid,
        imageId,
      ]);
    });
  });
});
