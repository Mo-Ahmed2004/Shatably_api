import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AdminRole,
  ApplicationStatus,
  ContractStatus,
  JobPostStatus,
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

const TEST_EMAIL_DOMAIN = '@phase4.test.shatably.local';
const PASSWORD = 'Password123!';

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

const api = (path, cookies, { method = 'GET', json } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Cookie: cookies,
      ...(json !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });

const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

// Payment.milestone_id and Contract.app_id are onDelete: Restrict, so delete payments -> contracts -> users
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
      lname: 'Phase4',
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
      description: 'Phase 4 plumbing specialist',
      doc_status: ProviderDocStatus.APPROVED,
      trades: { create: [{ trade: trade_types.PLUMBING }] },
      worker: { create: { hourly_rate: 150 } },
    },
  },
});

const createPostAndContract = async ({ clientCookie, providerCookie, title }) => {
  const postRes = await api('/posts', clientCookie, {
    method: 'POST',
    json: {
      title,
      property_type: 'Apartment',
      location: 'Cairo',
      budget: 12000,
      trades: [{ type: trade_types.PLUMBING, count: 1 }],
    },
  });
  assert.equal(postRes.status, 201);
  const { post } = (await postRes.json()).data;

  const applyRes = await api(`/posts/${post.post_id}/applications`, providerCookie, {
    method: 'POST',
    json: {
      bid: 12000,
      message: 'Ready to deliver',
      start_date: inDays(5),
      duration: '3 weeks',
      milestones: [
        { title: 'Ms1', description: 'Rough-in', amount: 4000, due_date: inDays(10) },
        { title: 'Ms2', description: 'Finishing', amount: 8000, due_date: inDays(20) },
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
  const accepted = (await acceptRes.json()).data.application;

  return {
    postId: post.post_id,
    appId: application.app_id,
    contractId: accepted.contract.c_id,
    milestones: application.milestones,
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

describe('Phase 4 Delivery integration (contracts & milestones)', () => {
  it('runs the full milestone lifecycle, payment creation, auto-completion, contact sharing, and admin termination', async () => {
    const client = await seedUser('client', '01094000001', { client: { create: {} } });
    const providerA = await seedUser('providera', '01094000002', verifiedProviderRole());
    const providerB = await seedUser('providerb', '01094000003', verifiedProviderRole());
    await seedUser('moderator', '01094000004', {
      admin: { create: { role: AdminRole.MODERATOR } },
    });

    const clientCookie = await loginAs(client.email);
    const provACookie = await loginAs(providerA.email);
    const provBCookie = await loginAs(providerB.email);
    const modCookie = await loginAs(`moderator${TEST_EMAIL_DOMAIN}`);

    // Before sharing a contract, client does NOT see providerA's contact info
    const beforeProfileRes = await api(`/providers/${providerA.u_id}`, clientCookie);
    assert.equal(beforeProfileRes.status, 200);
    const beforeProfile = (await beforeProfileRes.json()).data.provider;
    assert.equal('phone_num' in beforeProfile, false);

    // Seed contract 1 via Phase 3 API (post -> apply with 2 milestones -> accept)
    const c1 = await createPostAndContract({
      clientCookie,
      providerCookie: provACookie,
      title: 'Main Kitchen Plumbing',
    });
    const [ms1, ms2] = c1.milestones;

    // After sharing a contract, client DOES see providerA's contact info
    const afterProfileRes = await api(`/providers/${providerA.u_id}`, clientCookie);
    assert.equal(afterProfileRes.status, 200);
    const afterProfile = (await afterProfileRes.json()).data.provider;
    assert.equal(afterProfile.phone_num, providerA.phone_num);

    // 1. Provider moves Ms1 IN_PROGRESS -> SUBMITTED; client REJECTED (with reason) -> provider re-submits -> client COMPLETED
    const startRes = await api(
      `/contracts/${c1.contractId}/milestones/${ms1.m_id}/status`,
      provACookie,
      { method: 'PATCH', json: { status: MilestoneStatus.IN_PROGRESS } }
    );
    assert.equal(startRes.status, 200);

    const submit1Res = await api(
      `/contracts/${c1.contractId}/milestones/${ms1.m_id}/status`,
      provACookie,
      { method: 'PATCH', json: { status: MilestoneStatus.SUBMITTED } }
    );
    assert.equal(submit1Res.status, 200);

    const rejectRes = await api(
      `/contracts/${c1.contractId}/milestones/${ms1.m_id}/status`,
      clientCookie,
      { method: 'PATCH', json: { status: MilestoneStatus.REJECTED, reason: 'Check valve loose' } }
    );
    assert.equal(rejectRes.status, 200);

    const resubmitRes = await api(
      `/contracts/${c1.contractId}/milestones/${ms1.m_id}/status`,
      provACookie,
      { method: 'PATCH', json: { status: MilestoneStatus.SUBMITTED } }
    );
    assert.equal(resubmitRes.status, 200);

    const complete1Res = await api(
      `/contracts/${c1.contractId}/milestones/${ms1.m_id}/status`,
      clientCookie,
      { method: 'PATCH', json: { status: MilestoneStatus.COMPLETED } }
    );
    assert.equal(complete1Res.status, 200);
    const complete1Body = (await complete1Res.json()).data;
    assert.equal(complete1Body.milestone.status, MilestoneStatus.COMPLETED);
    assert.equal(complete1Body.contract.status, ContractStatus.ACTIVE);

    // Verify exactly one Payment row exists in PostgreSQL with UNPAID and fee_percent = 10
    const payments = await prisma.payment.findMany({ where: { milestone_id: ms1.m_id } });
    assert.equal(payments.length, 1);
    assert.equal(payments[0].status, PaymentStatus.UNPAID);
    assert.equal(Number(payments[0].fee_percent), 10);

    // 2. GET /contracts/:id as client: Ms1 has payment.total_amount and canUploadPayment: true; Ms2 payment: null
    const detailRes = await api(`/contracts/${c1.contractId}`, clientCookie);
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()).data;
    assert.equal(detail.milestones[0].payment.fee_amount, '400.00');
    assert.equal(detail.milestones[0].payment.total_amount, '4400.00');
    assert.equal(detail.milestones[0].permissions.canUploadPayment, true);
    assert.equal(detail.milestones[1].payment, null);
    assert.equal(detail.counterpart.phone_num, providerA.phone_num);

    const listRes = await api('/contracts', clientCookie);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()).data;
    assert.equal(listBody.items.length, 1);
    assert.deepEqual(listBody.items[0].progress, { completed: 1, total: 2 });

    // 3. Complete Ms2 -> contract COMPLETED and post COMPLETED
    const submit2Res = await api(
      `/contracts/${c1.contractId}/milestones/${ms2.m_id}/status`,
      provACookie,
      { method: 'PATCH', json: { status: MilestoneStatus.SUBMITTED } }
    );
    assert.equal(submit2Res.status, 200);

    const complete2Res = await api(
      `/contracts/${c1.contractId}/milestones/${ms2.m_id}/status`,
      clientCookie,
      { method: 'PATCH', json: { status: MilestoneStatus.COMPLETED } }
    );
    assert.equal(complete2Res.status, 200);
    assert.equal((await complete2Res.json()).data.contract.status, ContractStatus.COMPLETED);

    const dbContract = await prisma.contract.findUnique({ where: { c_id: c1.contractId } });
    const dbPost = await prisma.jobPost.findUnique({ where: { post_id: c1.postId } });
    assert.equal(dbContract.status, ContractStatus.COMPLETED);
    assert.equal(dbPost.status, JobPostStatus.COMPLETED);

    // Verify PAYMENT_STATUS notification was sent to client
    const paymentNotifs = await prisma.notification.findMany({
      where: { recipient_id: client.u_id, type: NotificationType.PAYMENT_STATUS },
    });
    assert.equal(paymentNotifs.length, 2);

    // 4. Unrelated provider gets 404 on the contract
    const hiddenRes = await api(`/contracts/${c1.contractId}`, provBCookie);
    assert.equal(hiddenRes.status, 404);

    // Admin (moderator) terminates another active contract -> milestone changes are then 409
    const c2 = await createPostAndContract({
      clientCookie,
      providerCookie: provBCookie,
      title: 'Guest Bathroom Plumbing',
    });

    const termRes = await api(`/contracts/${c2.contractId}/status`, modCookie, {
      method: 'PATCH',
      json: { status: ContractStatus.TERMINATED, reason: 'Mutual cancellation' },
    });
    assert.equal(termRes.status, 200);
    assert.equal((await termRes.json()).data.contract.status, ContractStatus.TERMINATED);

    const blockedMsRes = await api(
      `/contracts/${c2.contractId}/milestones/${c2.milestones[0].m_id}/status`,
      provBCookie,
      { method: 'PATCH', json: { status: MilestoneStatus.IN_PROGRESS } }
    );
    assert.equal(blockedMsRes.status, 409);
  });
});
