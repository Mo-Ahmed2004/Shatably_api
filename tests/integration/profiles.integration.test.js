import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AdminRole,
  NotificationType,
  ProviderDocStatus,
  UserStatus,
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

const TEST_EMAIL_DOMAIN = '@phase1.test.shatably.local';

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

const loginAs = async (email, password = 'Password123!') => {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  return toCookieHeader(res);
};

before(async () => {
  fakeStorage = await setupFakeStorage();

  ({ default: app } = await import('../../src/app.js'));
  ({ default: prisma, connectDB, disconnectDB } = await import('../../src/config/DBconnection.js'));
  ({ hashPassword } = await import('../../src/utils/password.js'));

  await connectDB();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  fakeStorage.reset();
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_DOMAIN } },
  });
});

after(async () => {
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_DOMAIN } },
  });
  fakeStorage.restore();
  await new Promise((resolve) => server.close(resolve));
  await disconnectDB();
});

describe('Phase 1 Profiles Integration (/api/v1/users & /api/v1/providers + PostgreSQL)', () => {
  it('runs the full profiles, verification docs, search visibility, and admin status lifecycle', async () => {
    const pwHash = await hashPassword('Password123!');

    // Seed a Super Admin and a Moderator for this test suite
    const superAdmin = await prisma.user.create({
      data: {
        fname: 'Super',
        lname: 'Admin',
        email: `superadmin${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201055500001',
        password: pwHash,
        city: 'Cairo',
        admin: { create: { role: AdminRole.SUPER_ADMIN } },
      },
    });

    await prisma.user.create({
      data: {
        fname: 'Mod',
        lname: 'Admin',
        email: `moderator${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201055500002',
        password: pwHash,
        city: 'Cairo',
        admin: { create: { role: AdminRole.MODERATOR } },
      },
    });

    const superAdminCookies = await loginAs(`superadmin${TEST_EMAIL_DOMAIN}`);
    const moderatorCookies = await loginAs(`moderator${TEST_EMAIL_DOMAIN}`);

    // 1. Sign up a client and a worker; worker (PENDING) must be absent from GET /providers
    const clientSignupRes = await fetch(`${baseUrl}/api/v1/auth/signup/client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fname: 'Ahmed',
        lname: 'Client',
        email: `client${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201055500003',
        password: 'Password123!',
        city: 'Cairo',
      }),
    });
    assert.equal(clientSignupRes.status, 201);
    const clientCookies = toCookieHeader(clientSignupRes);
    const { data: { user: clientUser } } = await clientSignupRes.json();

    const workerSignupRes = await fetch(`${baseUrl}/api/v1/auth/signup/provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider_type: 'worker',
        fname: 'Mona',
        lname: 'Electrician',
        email: `worker${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201055500004',
        password: 'Password123!',
        city: 'Giza',
        description: 'Residential electrician',
        trades: [trade_types.ELECTRICAL],
        hourly_rate: 150,
      }),
    });
    assert.equal(workerSignupRes.status, 201);
    const workerCookies = toCookieHeader(workerSignupRes);
    const { data: { user: workerUser } } = await workerSignupRes.json();

    // Check GET /auth/me includes created_at and provider.avg_rating
    const workerMeRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: workerCookies },
    });
    assert.equal(workerMeRes.status, 200);
    const workerMe = await workerMeRes.json();
    assert.ok(workerMe.data.user.created_at);
    assert.equal('avg_rating' in workerMe.data.user.provider, true);

    const hiddenSearchRes = await fetch(
      `${baseUrl}/api/v1/providers?q=Mona&doc_status=${ProviderDocStatus.PENDING}`,
      { headers: { Cookie: clientCookies } }
    );
    assert.equal(hiddenSearchRes.status, 200);
    const hiddenSearch = await hiddenSearchRes.json();
    assert.equal(
      hiddenSearch.data.items.some((p) => p.u_id === workerUser.u_id),
      false
    );

    // 2. Worker uploads a PDF -> GET /providers/:providerId/docs is 403 for worker & client, 200 for admin
    const form = new FormData();
    form.append('docs', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'national-id.pdf');

    const uploadRes = await fetch(`${baseUrl}/api/v1/providers/me/docs`, {
      method: 'POST',
      headers: { Cookie: workerCookies },
      body: form,
    });
    assert.equal(uploadRes.status, 201);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.data.docs.length, 1);
    const docId = uploadJson.data.docs[0].id;

    const workerDocsRes = await fetch(`${baseUrl}/api/v1/providers/${workerUser.u_id}/docs`, {
      headers: { Cookie: workerCookies },
    });
    assert.equal(workerDocsRes.status, 403);

    const clientDocsRes = await fetch(`${baseUrl}/api/v1/providers/${workerUser.u_id}/docs`, {
      headers: { Cookie: clientCookies },
    });
    assert.equal(clientDocsRes.status, 403);

    const adminDocsRes = await fetch(`${baseUrl}/api/v1/providers/${workerUser.u_id}/docs`, {
      headers: { Cookie: superAdminCookies },
    });
    assert.equal(adminDocsRes.status, 200);
    const adminDocs = await adminDocsRes.json();
    assert.equal(adminDocs.data.docs.length, 1);
    assert.equal(
      adminDocs.data.docs[0].downloadUrl,
      `/api/v1/providers/${workerUser.u_id}/docs/${docId}/file`
    );

    const fileRedirectRes = await fetch(
      `${baseUrl}/api/v1/providers/${workerUser.u_id}/docs/${docId}/file`,
      {
        headers: { Cookie: superAdminCookies },
        redirect: 'manual',
      }
    );
    assert.equal(fileRedirectRes.status, 302);
    assert.ok(fileRedirectRes.headers.get('location')?.includes('provider-docs/'));

    // 3. Seeded admin approves -> worker appears in search, verified_at set, DOC_STATUS notification created
    const approveRes = await fetch(`${baseUrl}/api/v1/providers/${workerUser.u_id}/doc-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: superAdminCookies,
      },
      body: JSON.stringify({ status: ProviderDocStatus.APPROVED }),
    });
    assert.equal(approveRes.status, 200);
    const approvedJson = await approveRes.json();
    assert.equal(approvedJson.data.provider.doc_status, ProviderDocStatus.APPROVED);
    assert.equal(approvedJson.data.provider.verified_by_admin_id, superAdmin.u_id);
    assert.ok(approvedJson.data.provider.verified_at);

    const visibleSearchRes = await fetch(`${baseUrl}/api/v1/providers?q=Mona`, {
      headers: { Cookie: clientCookies },
    });
    assert.equal(visibleSearchRes.status, 200);
    const visibleSearch = await visibleSearchRes.json();
    const foundWorker = visibleSearch.data.items.find((p) => p.u_id === workerUser.u_id);
    assert.ok(foundWorker);
    assert.equal('email' in foundWorker, false);
    assert.equal('phone_num' in foundWorker, false);

    const docNotif = await prisma.notification.findFirst({
      where: { recipient_id: workerUser.u_id, type: NotificationType.DOC_STATUS },
    });
    assert.ok(docNotif);

    // Deleting a doc after approval is blocked with 409
    const deleteAfterApproveRes = await fetch(`${baseUrl}/api/v1/providers/me/docs/${docId}`, {
      method: 'DELETE',
      headers: { Cookie: workerCookies },
    });
    assert.equal(deleteAfterApproveRes.status, 409);

    // 4. Worker PATCH /providers/me with new trades -> provider_trades replaced (not appended)
    const updateProviderRes = await fetch(`${baseUrl}/api/v1/providers/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: workerCookies,
      },
      body: JSON.stringify({
        trades: [trade_types.PLUMBING, trade_types.PAINTING],
        hourly_rate: 220,
      }),
    });
    assert.equal(updateProviderRes.status, 200);
    const updatedProvider = await updateProviderRes.json();
    assert.deepEqual(
      updatedProvider.data.provider.trades.sort(),
      [trade_types.PAINTING, trade_types.PLUMBING].sort()
    );

    const dbTrades = await prisma.providerTrade.findMany({
      where: { provider_id: workerUser.u_id },
    });
    assert.equal(dbTrades.length, 2);
    assert.equal(dbTrades.some((t) => t.trade === trade_types.ELECTRICAL), false);

    // 5. Client PATCH /users/me with worker's email -> 409; valid update -> 200
    const conflictMeRes = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: clientCookies,
      },
      body: JSON.stringify({ email: workerUser.email }),
    });
    assert.equal(conflictMeRes.status, 409);

    const okMeRes = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: clientCookies,
      },
      body: JSON.stringify({ city: 'Alexandria' }),
    });
    assert.equal(okMeRes.status, 200);
    const okMeJson = await okMeRes.json();
    assert.equal(okMeJson.data.user.city, 'Alexandria');
    assert.ok(okMeJson.data.user.created_at);

    // 6. Admin suspends client -> client's refresh token is revoked + ACCOUNT_STATUS notification created
    const suspendRes = await fetch(`${baseUrl}/api/v1/users/${clientUser.u_id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: moderatorCookies,
      },
      body: JSON.stringify({ status: UserStatus.SUSPENDED }),
    });
    assert.equal(suspendRes.status, 200);

    const refreshAfterSuspendRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: clientCookies },
    });
    assert.ok([401, 403].includes(refreshAfterSuspendRes.status));

    const statusNotif = await prisma.notification.findFirst({
      where: { recipient_id: clientUser.u_id, type: NotificationType.ACCOUNT_STATUS },
    });
    assert.ok(statusNotif);

    // 7. Moderator tries to ban the super admin -> 403
    const modBanSuperRes = await fetch(`${baseUrl}/api/v1/users/${superAdmin.u_id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: moderatorCookies,
      },
      body: JSON.stringify({ status: UserStatus.BANNED }),
    });
    assert.equal(modBanSuperRes.status, 403);
  });
});
