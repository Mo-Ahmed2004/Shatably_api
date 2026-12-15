import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  ApplicationStatus,
  ContractStatus,
  InvitationStatus,
  JobPostStatus,
  NotificationType,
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

const TEST_EMAIL_DOMAIN = '@phase3.test.shatably.local';
const PASSWORD = 'Password123!';
const RUN_TAG = `P3hire${Date.now()}`; // unique search term for this run's providers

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

const applicationBody = (bid) => ({
  bid,
  message: 'Ready to start',
  start_date: inDays(7),
  duration: '2 weeks',
  milestones: [
    { title: 'First half', amount: bid / 2, due_date: inDays(10) },
    { title: 'Second half', amount: bid / 2, due_date: inDays(20) },
  ],
});

// contracts.app_id is onDelete: Restrict, so contracts must go before the users that cascade to applications
const cleanup = async () => {
  const testUser = { email: { endsWith: TEST_EMAIL_DOMAIN } };
  await prisma.contract.deleteMany({ where: { application: { provider: { user: testUser } } } });
  await prisma.user.deleteMany({ where: testUser });
};

// Users are seeded directly; signup and admin approval are covered by Phase 1 tests
const seedUser = async (key, phone, role) =>
  prisma.user.create({
    data: {
      fname: key,
      lname: 'Phase3',
      email: `${key}${TEST_EMAIL_DOMAIN}`,
      phone_num: phone,
      password: await hashPassword(PASSWORD),
      city: 'Cairo',
      ...role,
    },
  });

const providerRole = (doc_status) => ({
  provider: {
    create: {
      description: `${RUN_TAG} plumbing specialist`,
      doc_status,
      trades: { create: [{ trade: trade_types.PLUMBING }] },
      worker: { create: { hourly_rate: 120 } },
    },
  },
});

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
  fakeStorage.restore();
  await new Promise((resolve) => server.close(resolve));
  await disconnectDB();
});

describe('Phase 3 Hiring Integration (invitations + applications + PostgreSQL)', () => {
  const users = {};
  const cookies = {};
  let postId;
  let appA;
  let appB;

  before(async () => {
    users.owner = await seedUser('owner', '+201077700001', { client: { create: {} } });
    users.provA = await seedUser('prova', '+201077700002', providerRole(ProviderDocStatus.APPROVED));
    users.provB = await seedUser('provb', '+201077700003', providerRole(ProviderDocStatus.APPROVED));
    users.provC = await seedUser('provc', '+201077700004', providerRole(ProviderDocStatus.PENDING));
    users.provD = await seedUser('provd', '+201077700005', providerRole(ProviderDocStatus.APPROVED));

    for (const key of Object.keys(users)) {
      cookies[key] = await loginAs(`${key.toLowerCase()}${TEST_EMAIL_DOMAIN}`);
    }

    const postRes = await api('/posts', cookies.owner, {
      method: 'POST',
      json: {
        title: `${RUN_TAG} Re-pipe apartment`,
        property_type: 'Apartment',
        location: 'Nasr City, Cairo',
        trades: [{ type: trade_types.PLUMBING, count: 2 }],
      },
    });
    assert.equal(postRes.status, 201);
    postId = (await postRes.json()).data.post.post_id;
  });

  it('A applies directly; B is invited and applying accepts the invitation (plan #1)', async () => {
    const aRes = await api(`/posts/${postId}/applications`, cookies.provA, {
      method: 'POST',
      json: applicationBody(1000),
    });
    assert.equal(aRes.status, 201);
    const aJson = await aRes.json();
    appA = aJson.data.application.app_id;
    assert.equal(aJson.data.application.status, ApplicationStatus.PENDING);
    assert.equal(aJson.data.application.milestones.length, 2);
    assert.equal(await prisma.milestone.count({ where: { app_id: appA } }), 2);

    const inviteRes = await api(`/posts/${postId}/invitations`, cookies.owner, {
      method: 'POST',
      json: { provider_id: users.provB.u_id, message: 'Please apply' },
    });
    assert.equal(inviteRes.status, 201);
    assert.equal((await inviteRes.json()).data.invitation.permissions.canCancel, true);

    // Inviting the same provider again, or someone who already applied, is a conflict
    const dupInvite = await api(`/posts/${postId}/invitations`, cookies.owner, {
      method: 'POST',
      json: { provider_id: users.provB.u_id },
    });
    assert.equal(dupInvite.status, 409);
    const appliedInvite = await api(`/posts/${postId}/invitations`, cookies.owner, {
      method: 'POST',
      json: { provider_id: users.provA.u_id },
    });
    assert.equal(appliedInvite.status, 409);

    const bRes = await api(`/posts/${postId}/applications`, cookies.provB, {
      method: 'POST',
      json: applicationBody(1200),
    });
    assert.equal(bRes.status, 201);
    appB = (await bRes.json()).data.application.app_id;

    const invitationB = await prisma.jobInvitation.findUnique({
      where: { post_id_provider_id: { post_id: postId, provider_id: users.provB.u_id } },
    });
    assert.equal(invitationB.status, InvitationStatus.ACCEPTED);

    const dupApply = await api(`/posts/${postId}/applications`, cookies.provA, {
      method: 'POST',
      json: applicationBody(1000),
    });
    assert.equal(dupApply.status, 409);
  });

  it('unverified provider C cannot apply (403) or be invited (404) (plan #2)', async () => {
    const applyRes = await api(`/posts/${postId}/applications`, cookies.provC, {
      method: 'POST',
      json: applicationBody(900),
    });
    assert.equal(applyRes.status, 403);

    const inviteRes = await api(`/posts/${postId}/invitations`, cookies.owner, {
      method: 'POST',
      json: { provider_id: users.provC.u_id },
    });
    assert.equal(inviteRes.status, 404);
  });

  it('provider search with forPost shows the invite flags to the owner only (plan #5)', async () => {
    const ownerRes = await api(`/providers?q=${RUN_TAG}&forPost=${postId}`, cookies.owner);
    assert.equal(ownerRes.status, 200);
    const items = (await ownerRes.json()).data.items;
    const byId = Object.fromEntries(items.map((p) => [p.u_id, p]));

    assert.equal(byId[users.provA.u_id].alreadyApplied, true);
    assert.equal(byId[users.provA.u_id].alreadyInvited, false);
    assert.equal(byId[users.provB.u_id].alreadyApplied, true);
    assert.equal(byId[users.provB.u_id].alreadyInvited, true);
    assert.equal(byId[users.provD.u_id].permissions.canInvite, true);
    assert.equal(byId[users.provA.u_id].permissions.canInvite, false);
    assert.equal(users.provC.u_id in byId, false); // unverified providers never appear

    const providerView = await (await api(`/providers?q=${RUN_TAG}&forPost=${postId}`, cookies.provD)).json();
    assert.equal(providerView.data.items.some((p) => 'alreadyApplied' in p), false);
  });

  it('declining and cancelling invitations', async () => {
    const inviteRes = await api(`/posts/${postId}/invitations`, cookies.owner, {
      method: 'POST',
      json: { provider_id: users.provD.u_id },
    });
    assert.equal(inviteRes.status, 201);
    const invId = (await inviteRes.json()).data.invitation.inv_id;

    const received = await (await api('/invitations', cookies.provD)).json();
    const mine = received.data.items.find((i) => i.inv_id === invId);
    assert.deepEqual(mine.permissions, { canDecline: true, canCancel: false, canApply: true });

    const declineRes = await api(`/invitations/${invId}/status`, cookies.provD, {
      method: 'PATCH',
      json: { status: InvitationStatus.DECLINED, reason: 'Fully booked' },
    });
    assert.equal(declineRes.status, 200);

    const again = await api(`/invitations/${invId}/status`, cookies.provD, {
      method: 'PATCH',
      json: { status: InvitationStatus.DECLINED },
    });
    assert.equal(again.status, 409);

    const cancelRes = await api(`/invitations/${invId}`, cookies.owner, { method: 'DELETE' });
    assert.equal(cancelRes.status, 409);

    const declineNote = await prisma.notification.findFirst({
      where: { recipient_id: users.owner.u_id, type: NotificationType.INVITATION_STATUS, message: { contains: 'Fully booked' } },
    });
    assert.ok(declineNote);
  });

  it('A cannot accept its own application (403); an unrelated provider sees neither (404) (plan #4)', async () => {
    const selfAccept = await api(`/applications/${appA}/status`, cookies.provA, {
      method: 'PATCH',
      json: { status: ApplicationStatus.ACCEPTED },
    });
    assert.equal(selfAccept.status, 403);

    assert.equal((await api(`/applications/${appA}`, cookies.provD)).status, 404);
    assert.equal((await api(`/applications/${appB}`, cookies.provD)).status, 404);
    assert.equal((await api(`/applications/${appA}`, cookies.provA)).status, 200);

    const details = await (await api(`/posts/${postId}`, cookies.owner)).json();
    assert.equal(details.data.applications.length, 2);
    assert.ok(details.data.applications.every((a) => a.permissions.canAccept));
    assert.equal(details.data.invitations.length, 2); // B (accepted) + D (declined)

    const providerDetails = await (await api(`/posts/${postId}`, cookies.provA)).json();
    assert.equal(providerDetails.data.myApplication.app_id, appA);
    assert.equal('applications' in providerDetails.data, false);
  });

  it('accepting A creates a contract and starts the post; B stays PENDING and can be hired too (plan #3)', async () => {
    const acceptA = await api(`/applications/${appA}/status`, cookies.owner, {
      method: 'PATCH',
      json: { status: ApplicationStatus.ACCEPTED },
    });
    assert.equal(acceptA.status, 200);
    const acceptedA = (await acceptA.json()).data.application;
    assert.equal(acceptedA.status, ApplicationStatus.ACCEPTED);
    assert.ok(acceptedA.contract?.c_id);

    const contractA = await prisma.contract.findUnique({ where: { app_id: appA } });
    assert.equal(contractA.status, ContractStatus.ACTIVE);
    assert.equal(
      (await prisma.jobPost.findUnique({ where: { post_id: postId } })).status,
      JobPostStatus.IN_PROGRESS
    );
    assert.equal(
      (await prisma.jobApplication.findUnique({ where: { app_id: appB } })).status,
      ApplicationStatus.PENDING
    );

    // New applications need an OPEN post
    const lateApply = await api(`/posts/${postId}/applications`, cookies.provD, {
      method: 'POST',
      json: applicationBody(500),
    });
    assert.equal(lateApply.status, 409);

    const acceptB = await api(`/applications/${appB}/status`, cookies.owner, {
      method: 'PATCH',
      json: { status: ApplicationStatus.ACCEPTED },
    });
    assert.equal(acceptB.status, 200);
    assert.equal(await prisma.contract.count({ where: { application: { post_id: postId } } }), 2);
    assert.equal(
      (await prisma.jobPost.findUnique({ where: { post_id: postId } })).status,
      JobPostStatus.IN_PROGRESS
    );
  });

  it('notifications: owner got 2 NEW_APPLICATION, A got APPLICATION_STATUS (plan #6)', async () => {
    assert.equal(
      await prisma.notification.count({
        where: { recipient_id: users.owner.u_id, type: NotificationType.NEW_APPLICATION },
      }),
      2
    );
    const acceptedNote = await prisma.notification.findFirst({
      where: { recipient_id: users.provA.u_id, type: NotificationType.APPLICATION_STATUS },
    });
    assert.ok(acceptedNote);
    assert.match(acceptedNote.link, /^\/contracts\//);

    assert.ok(
      await prisma.notification.findFirst({
        where: { recipient_id: users.provB.u_id, type: NotificationType.NEW_INVITATION },
      })
    );

    // Scoped lists: the owner sees both applications, A only its own
    const ownerList = await (await api(`/applications?postId=${postId}`, cookies.owner)).json();
    assert.equal(ownerList.data.items.length, 2);
    const aList = await (await api('/applications', cookies.provA)).json();
    assert.deepEqual(
      aList.data.items.map((a) => a.app_id),
      [appA]
    );
  });
});
