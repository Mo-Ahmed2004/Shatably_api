import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ADMIN_ROLES, ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockAdminService = {
  getActiveAdmin: mock.fn(),
  listAdmins: mock.fn(),
  createAdmin: mock.fn(),
  changeAdminRole: mock.fn(),
  deleteAdmin: mock.fn(),
};
const mockStatsService = { getStats: mock.fn(), getReport: mock.fn() };

const { getActiveAdmin, ...adminActions } = mockAdminService;
const businessCalls = { ...adminActions, ...mockStatsService };

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/admins.js', { exports: mockAdminService });
  mock.module('../../src/services/stats.js', { exports: mockStatsService });

  const { default: app } = await import('../../src/app.js');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const userId = '11111111-1111-4111-8111-111111111111';
const adminId = '22222222-2222-4222-8222-222222222222';

const newAdmin = {
  fname: 'Mona',
  lname: 'Adel',
  email: 'mona@example.com',
  phone_num: '+201012345678',
  city: 'Cairo',
  password: 'Password123!',
  role: ADMIN_ROLES.MODERATOR,
};

const request = (path, { method = 'GET', role = ROLES.ADMIN, body } = {}) =>
  fetch(`${baseUrl}/api/v1/admin${path}`, {
    method,
    headers: {
      ...(role && { Cookie: `accessToken=${signAccessToken({ sub: userId, role })}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

const rolePath = `/admins/${adminId}/role`;
const ALL_ROUTES = [
  ['/admins', {}],
  ['/admins', { method: 'POST', body: newAdmin }],
  [rolePath, { method: 'PATCH', body: { role: ADMIN_ROLES.SUPER_ADMIN } }],
  [`/admins/${adminId}`, { method: 'DELETE' }],
  ['/stats', {}],
  ['/reports/payments', {}],
  ['/reports/trades', {}],
  ['/reports/provider-performance', {}],
];

const expectEveryRoute = async (status, options) => {
  for (const [path, base] of ALL_ROUTES) {
    const res = await request(path, { ...base, ...options });
    assert.equal(res.status, status, `${base.method ?? 'GET'} ${path}`);
  }
  Object.entries(businessCalls).forEach(([name, fn]) => {
    assert.equal(fn.mock.callCount(), 0, `${name} must not run`);
  });
};

describe('Admin HTTP Routes (/api/v1/admin)', () => {
  beforeEach(() => {
    Object.values({ ...businessCalls, getActiveAdmin }).forEach((fn) => fn.mock.resetCalls());
    getActiveAdmin.mock.mockImplementation(async () => ({
      u_id: userId,
      role: ADMIN_ROLES.SUPER_ADMIN,
    }));
  });

  describe('access: every route is for active super admins only', () => {
    it('returns 401 without a cookie', () => expectEveryRoute(401, { role: null }));

    it('returns 403 for clients', () => expectEveryRoute(403, { role: ROLES.CLIENT }));

    it('returns 403 for providers', () => expectEveryRoute(403, { role: ROLES.PROVIDER }));

    it('returns 403 for moderators', async () => {
      getActiveAdmin.mock.mockImplementation(async () => ({
        u_id: userId,
        role: ADMIN_ROLES.MODERATOR,
      }));
      await expectEveryRoute(403);
    });

    it('returns 403 for suspended, banned or deleted admins', async () => {
      getActiveAdmin.mock.mockImplementation(async () => null);
      await expectEveryRoute(403);
    });
  });

  describe('admin accounts', () => {
    it('GET /admins returns the items', async () => {
      const data = { items: [{ u_id: adminId, role: ADMIN_ROLES.MODERATOR }] };
      mockAdminService.listAdmins.mock.mockImplementationOnce(async () => data);
      const res = await request('/admins');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { status: 'success', data });
    });

    it('POST /admins validates the body and returns 201', async () => {
      const invalid = { method: 'POST', body: { ...newAdmin, email: 'nope' } };
      assert.equal((await request('/admins', invalid)).status, 400);
      assert.equal(mockAdminService.createAdmin.mock.callCount(), 0);

      mockAdminService.createAdmin.mock.mockImplementationOnce(async () => ({ u_id: adminId }));
      const res = await request('/admins', { method: 'POST', body: newAdmin });
      assert.equal(res.status, 201);
      assert.equal((await res.json()).data.admin.u_id, adminId);
      const [viewer, body] = mockAdminService.createAdmin.mock.calls[0].arguments;
      assert.equal(viewer.u_id, userId);
      assert.deepEqual(body, newAdmin);
    });

    it('PATCH /admins/:adminId/role validates the id and role', async () => {
      const body = { role: ADMIN_ROLES.SUPER_ADMIN };
      const badId = await request('/admins/nope/role', { method: 'PATCH', body });
      assert.equal(badId.status, 400);
      const badRole = await request(rolePath, { method: 'PATCH', body: { role: 'client' } });
      assert.equal(badRole.status, 400);

      mockAdminService.changeAdminRole.mock.mockImplementationOnce(async () => body);
      const res = await request(rolePath, { method: 'PATCH', body });
      assert.equal(res.status, 200);
      assert.deepEqual((await res.json()).data.admin, body);
      const args = mockAdminService.changeAdminRole.mock.calls[0].arguments;
      assert.deepEqual(args.slice(1), [adminId, body]);
    });

    it('DELETE /admins/:adminId validates the id and returns 204', async () => {
      const badId = await request('/admins/nope', { method: 'DELETE' });
      assert.equal(badId.status, 400);
      assert.equal(mockAdminService.deleteAdmin.mock.callCount(), 0);

      mockAdminService.deleteAdmin.mock.mockImplementationOnce(async () => {});
      const res = await request(`/admins/${adminId}`, { method: 'DELETE' });
      assert.equal(res.status, 204);
      const [viewer, targetId] = mockAdminService.deleteAdmin.mock.calls[0].arguments;
      assert.equal(viewer.u_id, userId);
      assert.equal(targetId, adminId);
    });
  });

  describe('stats & reports', () => {
    it('GET /stats validates the period and passes dates to the service', async () => {
      assert.equal((await request('/stats?from=2026-12-31&to=2026-12-30')).status, 400);

      mockStatsService.getStats.mock.mockImplementationOnce(async () => ({ finance: {} }));
      const res = await request('/stats?from=2026-11-01&to=2026-11-30');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { status: 'success', data: { finance: {} } });
      const [period] = mockStatsService.getStats.mock.calls[0].arguments;
      assert.deepEqual(
        { ...period },
        { from: new Date('2026-11-01'), to: new Date('2026-11-30T23:59:59.999Z') }
      );
    });

    const report = {
      columns: ['post_title', 'amount'],
      rows: [{ post_title: 'Kitchen, full', amount: '4000.00' }],
    };

    it('GET /reports/:type rejects an unknown type or format, and returns JSON by default', async () => {
      assert.equal((await request('/reports/reviews')).status, 400);
      assert.equal((await request('/reports/users?format=pdf')).status, 400);

      mockStatsService.getReport.mock.mockImplementationOnce(async () => report);
      const res = await request('/reports/payments');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { status: 'success', data: report });
      assert.equal(mockStatsService.getReport.mock.calls[0].arguments[1], 'payments');
    });

    it('GET /reports/:type?format=csv downloads a named CSV file', async () => {
      mockStatsService.getReport.mock.mockImplementation(async () => report);
      const res = await request('/reports/payments?from=2026-11-01&to=2026-11-30&format=csv');
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /^text\/csv; charset=utf-8/i);
      assert.equal(
        res.headers.get('content-disposition'),
        'attachment; filename=payments-report-2026-11-01-2026-11-30.csv'
      );
      assert.equal(await res.text(), 'post_title,amount\r\n"Kitchen, full",4000.00\r\n');

      const noDates = await request('/reports/payments?format=csv');
      assert.equal(
        noDates.headers.get('content-disposition'),
        'attachment; filename=payments-report.csv'
      );
    });

    it('GET /reports/trades and /reports/provider-performance validate and pass sortBy & order', async () => {
      assert.equal((await request('/reports/trades?sortBy=bad_col')).status, 400);
      assert.equal((await request('/reports/trades?order=sideways')).status, 400);

      mockStatsService.getReport.mock.mockImplementationOnce(async () => ({
        columns: ['trade', 'total_posts'],
        rows: [{ trade: 'PLUMBING', total_posts: 5 }],
      }));
      const tradesRes = await request('/reports/trades?sortBy=avg_bid&order=asc');
      assert.equal(tradesRes.status, 200);
      const [, tradesType, tradesQuery] = mockStatsService.getReport.mock.calls[0].arguments;
      assert.equal(tradesType, 'trades');
      assert.equal(tradesQuery.sortBy, 'avg_bid');
      assert.equal(tradesQuery.order, 'asc');

      mockStatsService.getReport.mock.mockImplementationOnce(async () => ({
        columns: ['provider_name', 'win_rate_pct'],
        rows: [{ provider_name: 'Ahmed Hassan', win_rate_pct: '50.00' }],
      }));
      const provRes = await request('/reports/provider-performance?sortBy=win_rate_pct&order=desc');
      assert.equal(provRes.status, 200);
      const [, provType, provQuery] = mockStatsService.getReport.mock.calls[1].arguments;
      assert.equal(provType, 'provider-performance');
      assert.equal(provQuery.sortBy, 'win_rate_pct');
      assert.equal(provQuery.order, 'desc');
    });
  });
});
