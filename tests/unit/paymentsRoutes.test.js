import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PaymentStatus } from '@prisma/client';
import { ADMIN_ROLES, ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockPaymentService = {
  listPayments: mock.fn(),
  uploadProof: mock.fn(),
  getProofFile: mock.fn(),
  reviewPayment: mock.fn(),
};

const mockAdminService = {
  getActiveAdmin: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/payments.js', { exports: mockPaymentService });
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
const paymentId = '66666666-6666-4666-8666-666666666666';

const cookieFor = (role) => {
  const sub = { [ROLES.CLIENT]: clientId, [ROLES.PROVIDER]: providerId, [ROLES.ADMIN]: adminId }[
    role
  ] ?? clientId;
  return `accessToken=${signAccessToken({ sub, role })}`;
};

const request = (path, { method = 'GET', role, body, formData, redirect = 'manual' } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    redirect,
    headers: {
      ...(role && { Cookie: cookieFor(role) }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: formData ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });

describe('Payments HTTP Routes (/api/v1/payments)', () => {
  beforeEach(() => {
    Object.values(mockPaymentService).forEach((fn) => fn.mock.resetCalls());
    mockAdminService.getActiveAdmin.mock.resetCalls();
  });

  it('returns 401 without a cookie on every endpoint', async () => {
    const calls = [
      request('/payments'),
      request(`/payments/${paymentId}/verification`, { method: 'POST' }),
      request(`/payments/${paymentId}/verification`),
      request(`/payments/${paymentId}/status`, {
        method: 'PATCH',
        body: { status: PaymentStatus.COMPLETED },
      }),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 401);
  });

  describe('GET /payments', () => {
    it('validates query (400), blocks unknown role (403), and delegates for client/provider/admin', async () => {
      const badStatus = await request('/payments?status=INVALID', { role: ROLES.CLIENT });
      assert.equal(badStatus.status, 400);

      const badContract = await request('/payments?contractId=not-a-uuid', { role: ROLES.CLIENT });
      assert.equal(badContract.status, 400);

      const badRole = await request('/payments', { role: 'guest' });
      assert.equal(badRole.status, 403);

      for (const role of [ROLES.CLIENT, ROLES.PROVIDER, ROLES.ADMIN]) {
        mockPaymentService.listPayments.mock.mockImplementationOnce(async () => ({
          items: [],
          meta: { page: 1, limit: 20, total: 0, pages: 0 },
        }));
        const res = await request('/payments?status=UNPAID', { role });
        assert.equal(res.status, 200);
      }
      assert.equal(mockPaymentService.listPayments.mock.callCount(), 3);
    });
  });

  describe('POST /payments/:paymentId/verification', () => {
    it('blocks provider and admin with 403 at route level', async () => {
      for (const role of [ROLES.PROVIDER, ROLES.ADMIN]) {
        const res = await request(`/payments/${paymentId}/verification`, {
          method: 'POST',
          role,
        });
        assert.equal(res.status, 403);
      }
      assert.equal(mockPaymentService.uploadProof.mock.callCount(), 0);
    });

    it('rejects invalid paymentId UUID (400) and wrong MIME type (400)', async () => {
      const badId = await request('/payments/not-a-uuid/verification', {
        method: 'POST',
        role: ROLES.CLIENT,
      });
      assert.equal(badId.status, 400);

      const badMimeForm = new FormData();
      badMimeForm.append('proof', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'doc.pdf');
      const badMime = await request(`/payments/${paymentId}/verification`, {
        method: 'POST',
        role: ROLES.CLIENT,
        formData: badMimeForm,
      });
      assert.equal(badMime.status, 400);
      assert.equal(mockPaymentService.uploadProof.mock.callCount(), 0);
    });

    it('accepts a valid PNG upload and delegates req.file to the service', async () => {
      mockPaymentService.uploadProof.mock.mockImplementationOnce(async () => ({
        payment: { p_id: paymentId, status: PaymentStatus.PENDING_VERIFICATION, hasProof: true },
      }));

      const form = new FormData();
      form.append('proof', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), 'proof.png');

      const res = await request(`/payments/${paymentId}/verification`, {
        method: 'POST',
        role: ROLES.CLIENT,
        formData: form,
      });
      assert.equal(res.status, 200);
      assert.equal(mockPaymentService.uploadProof.mock.callCount(), 1);
      const [, calledPaymentId, uploadedFile] = mockPaymentService.uploadProof.mock.calls[0].arguments;
      assert.equal(calledPaymentId, paymentId);
      assert.equal(uploadedFile.mimetype, 'image/png');
    });
  });

  describe('GET /payments/:paymentId/verification', () => {
    it('blocks provider with 403 at the route level', async () => {
      const res = await request(`/payments/${paymentId}/verification`, { role: ROLES.PROVIDER });
      assert.equal(res.status, 403);
      assert.equal(mockPaymentService.getProofFile.mock.callCount(), 0);
    });

    it('validates UUID (400) and redirects (302) for client and admin', async () => {
      const badId = await request('/payments/not-a-uuid/verification', { role: ROLES.ADMIN });
      assert.equal(badId.status, 400);

      const signedUrl = 'https://storage.test.local/shatably-private/payment-proofs/abc.png?sig=1';
      for (const role of [ROLES.CLIENT, ROLES.ADMIN]) {
        mockPaymentService.getProofFile.mock.mockImplementationOnce(async () => signedUrl);
        const res = await request(`/payments/${paymentId}/verification`, { role });
        assert.equal(res.status, 302);
        assert.equal(res.headers.get('location'), signedUrl);
      }
    });
  });

  describe('PATCH /payments/:paymentId/status', () => {
    it('blocks non-admin roles and inactive admins with 403', async () => {
      for (const role of [ROLES.CLIENT, ROLES.PROVIDER]) {
        const res = await request(`/payments/${paymentId}/status`, {
          method: 'PATCH',
          role,
          body: { status: PaymentStatus.COMPLETED },
        });
        assert.equal(res.status, 403);
      }

      mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => null);
      const inactiveAdmin = await request(`/payments/${paymentId}/status`, {
        method: 'PATCH',
        role: ROLES.ADMIN,
        body: { status: PaymentStatus.COMPLETED },
      });
      assert.equal(inactiveAdmin.status, 403);
      assert.equal(mockPaymentService.reviewPayment.mock.callCount(), 0);
    });

    it('validates body (400 on invalid status) and allows active moderator to reject without reason or approve', async () => {
      mockAdminService.getActiveAdmin.mock.mockImplementation(async () => ({
        u_id: adminId,
        role: ADMIN_ROLES.MODERATOR,
      }));

      const invalidStatus = await request(`/payments/${paymentId}/status`, {
        method: 'PATCH',
        role: ROLES.ADMIN,
        body: { status: 'INVALID' },
      });
      assert.equal(invalidStatus.status, 400);

      mockPaymentService.reviewPayment.mock.mockImplementationOnce(async () => ({
        payment: { p_id: paymentId, status: PaymentStatus.REJECTED },
      }));
      const res = await request(`/payments/${paymentId}/status`, {
        method: 'PATCH',
        role: ROLES.ADMIN,
        body: { status: PaymentStatus.REJECTED },
      });
      assert.equal(res.status, 200);
      assert.equal(mockPaymentService.reviewPayment.mock.callCount(), 1);
      assert.equal(
        mockPaymentService.reviewPayment.mock.calls[0].arguments[0].adminRole,
        ADMIN_ROLES.MODERATOR
      );
    });
  });
});
