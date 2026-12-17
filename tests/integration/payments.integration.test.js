import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AdminRole,
  ApplicationStatus,
  MilestoneStatus,
  NotificationType,
  PaymentStatus,
  ProviderDocStatus,
  trade_types,
} from '@prisma/client';
import { setupFakeStorage } from './helpers/fakeStorage.js';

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

const TEST_EMAIL_DOMAIN = '@phase5.test.shatably.local';
const PASSWORD = 'Password123!';
const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

let app;
let prisma;
let connectDB;
let disconnectDB;
let hashPassword;
let fakeStorage;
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

const api = (path, cookies, { method = 'GET', json, formData, redirect = 'manual' } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    redirect,
    headers: {
      Cookie: cookies,
      ...(json !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: formData ?? (json !== undefined ? JSON.stringify(json) : undefined),
  });

const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const cleanup = async () => {
  const testUser = { email: { endsWith: TEST_EMAIL_DOMAIN } };
  await prisma.payment.deleteMany({
    where: { milestone: { application: { provider: { user: testUser } } } },
  });
  await prisma.contract.deleteMany({
    where: { application: { provider: { user: testUser } } },
  });
  await prisma.user.deleteMany({ where: testUser });
};

const seedUser = async (key, phone, role) =>
  prisma.user.create({
    data: {
      fname: key,
      lname: 'Phase5',
      email: `${key}${TEST_EMAIL_DOMAIN}`,
      phone_num: phone,
      password: await hashPassword(PASSWORD),
      city: 'Cairo',
      ...role,
    },
  });

const verifiedProviderRole = () => ({
  provider: {
    create: {
      description: 'Phase 5 plumbing specialist',
      doc_status: ProviderDocStatus.APPROVED,
      trades: { create: [{ trade: trade_types.PLUMBING }] },
      worker: { create: { hourly_rate: 150 } },
    },
  },
});

const reachCompletedMilestone = async ({ clientCookie, providerCookie }) => {
  const postRes = await api('/posts', clientCookie, {
    method: 'POST',
    json: {
      title: 'Bathroom Piping Upgrade',
      property_type: 'Apartment',
      location: 'Cairo',
      budget: 5000,
      trades: [{ type: trade_types.PLUMBING, count: 1 }],
    },
  });
  assert.equal(postRes.status, 201);
  const { post } = (await postRes.json()).data;

  const applyRes = await api(`/posts/${post.post_id}/applications`, providerCookie, {
    method: 'POST',
    json: {
      bid: 5000,
      message: 'Ready to start',
      start_date: inDays(3),
      duration: '1 week',
      milestones: [
        { title: 'Piping Installation', description: 'Main pipes', amount: 4000, due_date: inDays(7) },
        { title: 'Testing', description: 'Leak checks', amount: 1000, due_date: inDays(10) },
      ],
    },
  });
  assert.equal(applyRes.status, 201);
  const { application } = (await applyRes.json()).data;

  const acceptRes = await api(`/applications/${application.app_id}/status`, clientCookie, {
    method: 'PATCH',
    json: { status: ApplicationStatus.ACCEPTED },
  });
  assert.equal(acceptRes.status, 200);
  const contractId = (await acceptRes.json()).data.application.contract.c_id;
  const [ms1] = application.milestones;

  const submitRes = await api(`/contracts/${contractId}/milestones/${ms1.m_id}/status`, providerCookie, {
    method: 'PATCH',
    json: { status: MilestoneStatus.SUBMITTED },
  });
  assert.equal(submitRes.status, 200);

  const completeRes = await api(`/contracts/${contractId}/milestones/${ms1.m_id}/status`, clientCookie, {
    method: 'PATCH',
    json: { status: MilestoneStatus.COMPLETED },
  });
  assert.equal(completeRes.status, 200);
  const completeBody = (await completeRes.json()).data;

  return {
    contractId,
    milestoneId: ms1.m_id,
    paymentId: completeBody.milestone.payment.p_id,
  };
};

before(async () => {
  fakeStorage = await setupFakeStorage();

  ({ default: app } = await import('../../src/app.js'));
  ({ default: prisma, connectDB, disconnectDB } = await import('../../src/config/DBconnection.js'));
  ({ hashPassword } = await import('../../src/utils/password.js'));

  await connectDB();
  await cleanup();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
  await disconnectDB();
  fakeStorage.restore();
});

describe('Phase 5 Money integration (payments, proofs & admin review)', () => {
  it('runs the full payment proof upload, rejection, re-upload cleanup, and approval workflow', async () => {
    const client = await seedUser('client', '01095000001', { client: { create: {} } });
    const provider = await seedUser('provider', '01095000002', verifiedProviderRole());
    const otherProvider = await seedUser('otherprov', '01095000003', verifiedProviderRole());
    const moderator = await seedUser('moderator', '01095000004', {
      admin: { create: { role: AdminRole.MODERATOR } },
    });

    const clientCookie = await loginAs(client.email);
    const provCookie = await loginAs(provider.email);
    const otherProvCookie = await loginAs(otherProvider.email);
    const modCookie = await loginAs(moderator.email);

    const { contractId, paymentId } = await reachCompletedMilestone({
      clientCookie,
      providerCookie: provCookie,
    });

    // 1. Client GET /payments -> one UNPAID item with total_amount = amount * 1.10
    const clientListRes = await api(`/payments?contractId=${contractId}`, clientCookie);
    assert.equal(clientListRes.status, 200);
    const clientItems = (await clientListRes.json()).data.items;
    assert.equal(clientItems.length, 1);
    assert.equal(clientItems[0].p_id, paymentId);
    assert.equal(clientItems[0].status, PaymentStatus.UNPAID);
    assert.equal(clientItems[0].fee_percent, '10.00');
    assert.equal(clientItems[0].fee_amount, '400.00');
    assert.equal(clientItems[0].total_amount, '4400.00');
    assert.equal(clientItems[0].hasProof, false);
    assert.equal('verification_img' in clientItems[0], false);
    assert.equal(clientItems[0].permissions.canUploadProof, true);

    // Provider sees read-only item; unrelated provider sees nothing
    const provListRes = await api('/payments', provCookie);
    assert.equal(provListRes.status, 200);
    const provItems = (await provListRes.json()).data.items;
    assert.equal(provItems.length, 1);
    assert.equal(provItems[0].permissions.canUploadProof, false);
    assert.equal(provItems[0].permissions.canViewProof, false);

    const otherListRes = await api('/payments', otherProvCookie);
    assert.equal(otherListRes.status, 200);
    assert.equal((await otherListRes.json()).data.items.length, 0);

    // 2. Provider POST .../verification -> 403; Client uploads PNG -> PENDING_VERIFICATION
    const provUploadRes = await api(`/payments/${paymentId}/verification`, provCookie, {
      method: 'POST',
    });
    assert.equal(provUploadRes.status, 403);

    const firstForm = new FormData();
    firstForm.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'receipt-1.png');
    const firstUploadRes = await api(`/payments/${paymentId}/verification`, clientCookie, {
      method: 'POST',
      formData: firstForm,
    });
    assert.equal(firstUploadRes.status, 200);
    const firstUpload = (await firstUploadRes.json()).data.payment;
    assert.equal(firstUpload.status, PaymentStatus.PENDING_VERIFICATION);
    assert.equal(firstUpload.hasProof, true);

    const storedAfterFirst = [...fakeStorage.store.keys()];
    assert.equal(storedAfterFirst.length, 1);
    assert.match(storedAfterFirst[0], /^shatably-private\/payment-proofs\/.*\.png$/);
    const firstKey = storedAfterFirst[0];

    // 3. Provider GET .../verification -> 403; Admin -> 302 presigned URL
    const provGetProofRes = await api(`/payments/${paymentId}/verification`, provCookie);
    assert.equal(provGetProofRes.status, 403);

    const adminGetProofRes = await api(`/payments/${paymentId}/verification`, modCookie);
    assert.equal(adminGetProofRes.status, 302);
    const signedLocation = adminGetProofRes.headers.get('location');
    assert.ok(signedLocation);
    assert.match(signedLocation, /shatably-private\/payment-proofs\/.*\.png/);

    // 4. Admin rejects without reason -> 200 REJECTED + client notification
    const rejectRes = await api(`/payments/${paymentId}/status`, modCookie, {
      method: 'PATCH',
      json: { status: PaymentStatus.REJECTED },
    });
    assert.equal(rejectRes.status, 200);
    assert.equal((await rejectRes.json()).data.payment.status, PaymentStatus.REJECTED);

    const rejectNotis = await prisma.notification.findMany({
      where: {
        recipient_id: client.u_id,
        type: NotificationType.PAYMENT_STATUS,
        message: { contains: 'rejected' },
      },
    });
    assert.equal(rejectNotis.length, 1);

    // 5. Client re-uploads -> PENDING_VERIFICATION; old object gone; Admin approves -> COMPLETED
    const secondForm = new FormData();
    secondForm.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'receipt-2.png');
    const secondUploadRes = await api(`/payments/${paymentId}/verification`, clientCookie, {
      method: 'POST',
      formData: secondForm,
    });
    assert.equal(secondUploadRes.status, 200);
    assert.equal(fakeStorage.store.has(firstKey), false);
    assert.equal(fakeStorage.store.size, 1);

    const approveRes = await api(`/payments/${paymentId}/status`, modCookie, {
      method: 'PATCH',
      json: { status: PaymentStatus.COMPLETED },
    });
    assert.equal(approveRes.status, 200);
    assert.equal((await approveRes.json()).data.payment.status, PaymentStatus.COMPLETED);

    // Confirming a payment is final: rejecting a COMPLETED payment returns 409
    const rejectAfterApprove = await api(`/payments/${paymentId}/status`, modCookie, {
      method: 'PATCH',
      json: { status: PaymentStatus.REJECTED },
    });
    assert.equal(rejectAfterApprove.status, 409);

    const paymentRow = await prisma.payment.findUnique({ where: { p_id: paymentId } });
    assert.equal(paymentRow.status, PaymentStatus.COMPLETED);
    assert.equal(paymentRow.approved_by_admin_id, moderator.u_id);

    const [clientVerifiedNotis, providerVerifiedNotis] = await Promise.all([
      prisma.notification.findMany({
        where: {
          recipient_id: client.u_id,
          type: NotificationType.PAYMENT_STATUS,
          message: { contains: 'verified' },
        },
      }),
      prisma.notification.findMany({
        where: {
          recipient_id: provider.u_id,
          type: NotificationType.PAYMENT_STATUS,
          message: { contains: '4000.00' },
        },
      }),
    ]);
    assert.equal(clientVerifiedNotis.length, 1);
    assert.equal(providerVerifiedNotis.length, 1);
  });
});
