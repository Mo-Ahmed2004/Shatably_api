import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ContractStatus, MilestoneStatus } from '@prisma/client';
import { ADMIN_ROLES, ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockContractService = {
  listContracts: mock.fn(),
  getContract: mock.fn(),
  changeContractStatus: mock.fn(),
  changeMilestoneStatus: mock.fn(),
};

const mockAdminService = {
  getActiveAdmin: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/contracts.js', { exports: mockContractService });
  mock.module('../../src/services/admins.js', { exports: mockAdminService });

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
const contractId = '44444444-4444-4444-8444-444444444444';
const milestoneId = '55555555-5555-4555-8555-555555555555';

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

describe('Contracts HTTP Routes (/api/v1/contracts)', () => {
  beforeEach(() => {
    Object.values(mockContractService).forEach((fn) => fn.mock.resetCalls());
    mockAdminService.getActiveAdmin.mock.resetCalls();
  });

  it('returns 401 without a cookie on every endpoint', async () => {
    const calls = [
      request('/contracts'),
      request(`/contracts/${contractId}`),
      request(`/contracts/${contractId}/status`, {
        method: 'PATCH',
        body: { status: ContractStatus.TERMINATED },
      }),
      request(`/contracts/${contractId}/milestones/${milestoneId}/status`, {
        method: 'PATCH',
        body: { status: MilestoneStatus.IN_PROGRESS },
      }),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 401);
  });

  describe('GET /contracts & GET /contracts/:contractId', () => {
    it('validates query and params (400) and delegates to the service', async () => {
      const badQuery = await request('/contracts?status=INVALID', { role: ROLES.CLIENT });
      assert.equal(badQuery.status, 400);

      const badId = await request('/contracts/not-a-uuid', { role: ROLES.CLIENT });
      assert.equal(badId.status, 400);

      mockContractService.listContracts.mock.mockImplementationOnce(async () => ({
        items: [],
        meta: { page: 1, limit: 20, total: 0, pages: 0 },
      }));
      const listRes = await request('/contracts?status=ACTIVE', { role: ROLES.PROVIDER });
      assert.equal(listRes.status, 200);
      assert.equal(mockContractService.listContracts.mock.callCount(), 1);

      mockContractService.getContract.mock.mockImplementationOnce(async () => ({
        contract: { c_id: contractId, status: ContractStatus.ACTIVE },
      }));
      const detailRes = await request(`/contracts/${contractId}`, { role: ROLES.CLIENT });
      assert.equal(detailRes.status, 200);
      assert.equal(mockContractService.getContract.mock.calls[0].arguments[1], contractId);
    });
  });

  describe('PATCH /contracts/:contractId/status', () => {
    it('blocks non-admin roles with 403', async () => {
      for (const role of [ROLES.CLIENT, ROLES.PROVIDER]) {
        const res = await request(`/contracts/${contractId}/status`, {
          method: 'PATCH',
          role,
          body: { status: ContractStatus.TERMINATED },
        });
        assert.equal(res.status, 403);
      }
      assert.equal(mockContractService.changeContractStatus.mock.callCount(), 0);
    });

    it('allows a moderator to terminate a contract and rejects invalid bodies with 400', async () => {
      mockAdminService.getActiveAdmin.mock.mockImplementation(async () => ({
        u_id: adminId,
        role: ADMIN_ROLES.MODERATOR,
      }));

      const badBody = await request(`/contracts/${contractId}/status`, {
        method: 'PATCH',
        role: ROLES.ADMIN,
        body: { status: 'INVALID' },
      });
      assert.equal(badBody.status, 400);

      mockContractService.changeContractStatus.mock.mockImplementationOnce(async () => ({
        contract: { c_id: contractId, status: ContractStatus.TERMINATED },
      }));
      const res = await request(`/contracts/${contractId}/status`, {
        method: 'PATCH',
        role: ROLES.ADMIN,
        body: { status: ContractStatus.TERMINATED, reason: 'Admin review' },
      });
      assert.equal(res.status, 200);
      assert.equal(mockContractService.changeContractStatus.mock.callCount(), 1);
      assert.equal(mockContractService.changeContractStatus.mock.calls[0].arguments[0].adminRole, ADMIN_ROLES.MODERATOR);
    });
  });

  describe('PATCH /contracts/:contractId/milestones/:milestoneId/status', () => {
    it('blocks admin role with 403', async () => {
      const res = await request(`/contracts/${contractId}/milestones/${milestoneId}/status`, {
        method: 'PATCH',
        role: ROLES.ADMIN,
        body: { status: MilestoneStatus.COMPLETED },
      });
      assert.equal(res.status, 403);
      assert.equal(mockContractService.changeMilestoneStatus.mock.callCount(), 0);
    });

    it('validates params/body (400) and delegates with viewer, contractId, milestoneId, body', async () => {
      const badParams = await request(`/contracts/${contractId}/milestones/bad-id/status`, {
        method: 'PATCH',
        role: ROLES.PROVIDER,
        body: { status: MilestoneStatus.SUBMITTED },
      });
      assert.equal(badParams.status, 400);

      const badBody = await request(`/contracts/${contractId}/milestones/${milestoneId}/status`, {
        method: 'PATCH',
        role: ROLES.PROVIDER,
        body: { status: 'BAD' },
      });
      assert.equal(badBody.status, 400);

      mockContractService.changeMilestoneStatus.mock.mockImplementationOnce(async () => ({
        milestone: { m_id: milestoneId, status: MilestoneStatus.SUBMITTED },
        contract: { status: ContractStatus.ACTIVE },
      }));
      const res = await request(`/contracts/${contractId}/milestones/${milestoneId}/status`, {
        method: 'PATCH',
        role: ROLES.PROVIDER,
        body: { status: MilestoneStatus.SUBMITTED },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.data.milestone.status, MilestoneStatus.SUBMITTED);
      assert.equal(body.data.contract.status, ContractStatus.ACTIVE);
      assert.equal(mockContractService.changeMilestoneStatus.mock.calls[0].arguments[1], contractId);
      assert.equal(mockContractService.changeMilestoneStatus.mock.calls[0].arguments[2], milestoneId);
    });
  });
});
