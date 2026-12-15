import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AdminRole,
  ApplicationStatus,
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

const TEST_EMAIL_DOMAIN = '@phase2.test.shatably.local';
const PASSWORD = 'Password123!';
const RUN_TAG = `P2-${Date.now()}`; // keeps searches independent of leftover rows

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

const api = (path, cookies, { method = 'GET', json, form } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Cookie: cookies,
      ...(json !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: form ?? (json !== undefined ? JSON.stringify(json) : undefined),
  });

const pngBlob = (label) => new Blob([`fake-png-${label}`], { type: 'image/png' });

const cleanup = () =>
  prisma.user.deleteMany({ where: { email: { endsWith: TEST_EMAIL_DOMAIN } } });

// Seed users directly (signup + admin approval are covered by Phase 1 tests)
const seedUser = (key, phone, role, city = 'Cairo') =>
  hashPassword(PASSWORD).then((password) =>
    prisma.user.create({
      data: {
        fname: key,
        lname: 'Phase2',
        email: `${key}${TEST_EMAIL_DOMAIN}`,
        phone_num: phone,
        password,
        city,
        ...role,
      },
    })
  );

const providerRole = (doc_status) => ({
  provider: {
    create: {
      description: 'Plumbing and pipe repairs',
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

describe('Phase 2 Posts Integration (/api/v1/posts + PostgreSQL)', () => {
  const users = {};
  const cookies = {};
  let firstPostId;
  let secondPostId;

  before(async () => {
    users.owner = await seedUser('owner', '+201066600001', { client: { create: {} } });
    users.otherClient = await seedUser('otherclient', '+201066600002', { client: { create: {} } });
    users.verified = await seedUser('verified', '+201066600003', providerRole(ProviderDocStatus.APPROVED));
    users.unverified = await seedUser(
      'unverified',
      '+201066600004',
      providerRole(ProviderDocStatus.PENDING),
      'Giza'
    );
    users.admin = await seedUser('admin', '+201066600005', {
      admin: { create: { role: AdminRole.MODERATOR } },
    });

    for (const key of Object.keys(users)) {
      cookies[key] = await loginAs(`${key.toLowerCase()}${TEST_EMAIL_DOMAIN}`);
    }
  });

  it('1. client creates a post with 2 photos + 2 trades (multipart)', async () => {
    fakeStorage.reset();
    const form = new FormData();
    form.append('title', `${RUN_TAG} Renovate kitchen`);
    form.append('description', 'Replace pipes and repaint');
    form.append('property_type', 'Apartment');
    form.append('location', 'Nasr City, Cairo');
    form.append('budget', '15000');
    form.append(
      'trades',
      JSON.stringify([
        { type: trade_types.PLUMBING, count: 1 },
        { type: trade_types.PAINTING, count: 2 },
      ])
    );
    form.append('photos', pngBlob(1), 'one.png');
    form.append('photos', pngBlob(2), 'two.png');

    const res = await api('/posts', cookies.owner, { method: 'POST', form });
    assert.equal(res.status, 201);
    const { data } = await res.json();
    firstPostId = data.post.post_id;

    assert.equal(data.post.status, JobPostStatus.OPEN);
    assert.equal(data.post.posted_by, users.owner.u_id);
    assert.equal(data.post.photos.length, 2);

    const publicPrefix = `${process.env.STORAGE_PUBLIC_BUCKET}/post-photos/`;
    const endpoint = process.env.AWS_ENDPOINT_URL_S3.replace(/\/+$/, '');
    for (const photo of data.post.photos) {
      assert.ok(photo.url.startsWith(`${endpoint}/${publicPrefix}`), photo.url);
      assert.equal('photo_url' in photo, false);
    }

    const [postRow, tradeRows, photoRows] = await Promise.all([
      prisma.jobPost.findUnique({ where: { post_id: firstPostId } }),
      prisma.jobPostTrade.findMany({ where: { post_id: firstPostId } }),
      prisma.jobPostPhoto.findMany({ where: { post_id: firstPostId } }),
    ]);
    assert.ok(postRow);
    assert.equal(tradeRows.length, 2);
    assert.equal(photoRows.length, 2);
    // The DB stores the object key, never a full URL
    assert.ok(photoRows.every((p) => p.photo_url.startsWith('post-photos/')));

    const storedKeys = [...fakeStorage.store.keys()].filter((k) => k.startsWith(publicPrefix));
    assert.equal(storedKeys.length, 2);
  });

  it('2. providers see the OPEN post; only the verified one can apply', async () => {
    const searchRes = await api(`/posts?q=${encodeURIComponent(RUN_TAG)}`, cookies.verified);
    assert.equal(searchRes.status, 200);
    const search = await searchRes.json();
    assert.ok(search.data.items.some((p) => p.post_id === firstPostId));
    assert.equal(search.data.meta.page, 1);

    const recommendedRes = await api('/posts/recommended', cookies.verified);
    assert.equal(recommendedRes.status, 200);
    const recommended = await recommendedRes.json();
    assert.ok(recommended.data.items.some((p) => p.post_id === firstPostId));

    const verifiedDetails = await (await api(`/posts/${firstPostId}`, cookies.verified)).json();
    assert.equal(verifiedDetails.data.permissions.canApply, true);

    const unverifiedSearch = await (
      await api(`/posts?q=${encodeURIComponent(RUN_TAG)}`, cookies.unverified)
    ).json();
    assert.ok(unverifiedSearch.data.items.some((p) => p.post_id === firstPostId));

    const unverifiedRes = await api(`/posts/${firstPostId}`, cookies.unverified);
    assert.equal(unverifiedRes.status, 200);
    const unverifiedDetails = await unverifiedRes.json();
    assert.equal(unverifiedDetails.data.permissions.canApply, false);
    assert.equal(unverifiedDetails.data.permissions.canEdit, false);

    const ownerDetails = await (await api(`/posts/${firstPostId}`, cookies.owner)).json();
    assert.equal(ownerDetails.data.permissions.canEdit, true);
    assert.deepEqual(ownerDetails.data.permissions.allowedStatuses, [JobPostStatus.CANCELLED]);
  });

  it('3. another client gets 404 on the post and does not see it in their list', async () => {
    const res = await api(`/posts/${firstPostId}`, cookies.otherClient);
    assert.equal(res.status, 404);

    const list = await (await api('/posts', cookies.otherClient)).json();
    assert.equal(list.data.items.some((p) => p.post_id === firstPostId), false);
  });

  it('4. owner cancels: pending application rejected, invitation deleted, providers notified', async () => {
    // Phase 3 endpoints don't exist yet, so seed the pending hiring rows directly
    await prisma.jobApplication.create({
      data: {
        post_id: firstPostId,
        provider_id: users.unverified.u_id,
        bid: 14000,
        start_date: new Date('2027-01-10'),
        duration: '2 weeks',
      },
    });
    await prisma.jobInvitation.create({
      data: { post_id: firstPostId, provider_id: users.verified.u_id },
    });

    const res = await api(`/posts/${firstPostId}/status`, cookies.owner, {
      method: 'PATCH',
      json: { status: JobPostStatus.CANCELLED },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.post.status, JobPostStatus.CANCELLED);

    const application = await prisma.jobApplication.findUnique({
      where: { post_id_provider_id: { post_id: firstPostId, provider_id: users.unverified.u_id } },
    });
    assert.equal(application.status, ApplicationStatus.REJECTED);
    assert.equal(await prisma.jobInvitation.count({ where: { post_id: firstPostId } }), 0);

    assert.ok(
      await prisma.notification.findFirst({
        where: { recipient_id: users.unverified.u_id, type: NotificationType.APPLICATION_STATUS },
      })
    );
    assert.ok(
      await prisma.notification.findFirst({
        where: { recipient_id: users.verified.u_id, type: NotificationType.INVITATION_STATUS },
      })
    );

    // Verified provider has no application and lost the invitation -> hidden
    assert.equal((await api(`/posts/${firstPostId}`, cookies.verified)).status, 404);
    // The applicant can still open the post they applied to
    assert.equal((await api(`/posts/${firstPostId}`, cookies.unverified)).status, 200);

    // Cancelled posts can no longer be edited
    const editRes = await api(`/posts/${firstPostId}`, cookies.owner, {
      method: 'PATCH',
      json: { title: 'Too late' },
    });
    assert.equal(editRes.status, 409);
  });

  it('5. admin bans an OPEN post (owner notified with reason), then re-opens it', async () => {
    const createRes = await api('/posts', cookies.owner, {
      method: 'POST',
      json: {
        title: `${RUN_TAG} Paint villa`,
        property_type: 'Villa',
        location: 'Giza',
        trades: [{ type: trade_types.PAINTING, count: 3 }],
      },
    });
    assert.equal(createRes.status, 201);
    secondPostId = (await createRes.json()).data.post.post_id;

    const banRes = await api(`/posts/${secondPostId}/status`, cookies.admin, {
      method: 'PATCH',
      json: { status: JobPostStatus.BANNED, reason: 'Duplicate listing' },
    });
    assert.equal(banRes.status, 200);
    assert.equal((await banRes.json()).data.post.status, JobPostStatus.BANNED);

    const banNote = await prisma.notification.findFirst({
      where: { recipient_id: users.owner.u_id, type: NotificationType.POST_STATUS },
      orderBy: { created_at: 'desc' },
    });
    assert.ok(banNote);
    assert.match(banNote.message, /Duplicate listing/);

    // Admin sees BANNED posts when filtering by status; the owner cannot re-open it
    const adminList = await (
      await api(`/posts?status=${JobPostStatus.BANNED}&q=${encodeURIComponent(RUN_TAG)}`, cookies.admin)
    ).json();
    assert.ok(adminList.data.items.some((p) => p.post_id === secondPostId));

    const ownerReopen = await api(`/posts/${secondPostId}/status`, cookies.owner, {
      method: 'PATCH',
      json: { status: JobPostStatus.OPEN },
    });
    assert.equal(ownerReopen.status, 403);

    const reopenRes = await api(`/posts/${secondPostId}/status`, cookies.admin, {
      method: 'PATCH',
      json: { status: JobPostStatus.OPEN },
    });
    assert.equal(reopenRes.status, 200);
    assert.equal((await reopenRes.json()).data.post.status, JobPostStatus.OPEN);
    assert.equal(
      await prisma.notification.count({
        where: { recipient_id: users.owner.u_id, type: NotificationType.POST_STATUS },
      }),
      2
    );
  });

  it('6. edits replace trades, and photos are capped at 10 per post', async () => {
    const editRes = await api(`/posts/${secondPostId}`, cookies.owner, {
      method: 'PATCH',
      json: { trades: [{ type: trade_types.TILING, count: 1 }], budget: 9000 },
    });
    assert.equal(editRes.status, 200);
    const tradeRows = await prisma.jobPostTrade.findMany({ where: { post_id: secondPostId } });
    assert.deepEqual(
      tradeRows.map((t) => t.type),
      [trade_types.TILING]
    );

    const nine = new FormData();
    for (let i = 0; i < 9; i += 1) nine.append('photos', pngBlob(`n${i}`), `n${i}.png`);
    const addRes = await api(`/posts/${secondPostId}/photos`, cookies.owner, { method: 'POST', form: nine });
    assert.equal(addRes.status, 201);
    const added = (await addRes.json()).data.post.photos;
    assert.equal(added.length, 9);

    const two = new FormData();
    two.append('photos', pngBlob('x1'), 'x1.png');
    two.append('photos', pngBlob('x2'), 'x2.png');
    const overRes = await api(`/posts/${secondPostId}/photos`, cookies.owner, { method: 'POST', form: two });
    assert.equal(overRes.status, 409);
    assert.equal((await overRes.json()).message, 'A post can have at most 10 photos');
    assert.equal(await prisma.jobPostPhoto.count({ where: { post_id: secondPostId } }), 9);

    // Removing a photo deletes both the row and the stored object
    const [photo] = await prisma.jobPostPhoto.findMany({ where: { post_id: secondPostId }, take: 1 });
    const objectKey = `${process.env.STORAGE_PUBLIC_BUCKET}/${photo.photo_url}`;
    assert.ok(fakeStorage.store.has(objectKey));

    const delRes = await api(`/posts/${secondPostId}/photos/${photo.id}`, cookies.owner, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 204);
    assert.equal(await prisma.jobPostPhoto.count({ where: { post_id: secondPostId } }), 8);
    assert.equal(fakeStorage.store.has(objectKey), false);
  });
});
