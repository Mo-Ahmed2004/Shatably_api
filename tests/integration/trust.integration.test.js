import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AdminRole,
  ApplicationStatus,
  ContractStatus,
  MilestoneStatus,
  NotificationType,
  ProviderDocStatus,
  ReviewStatus,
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

const TEST_EMAIL_DOMAIN = '@phase6.test.shatably.local';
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

const api = (path, cookies, { method = 'GET', json, formData } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Cookie: cookies,
      ...(json !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: formData ?? (json !== undefined ? JSON.stringify(json) : undefined),
  });

const expectData = async (res, status = 200) => {
  const body = await res.json();
  assert.equal(res.status, status, JSON.stringify(body));
  return body.data;
};

const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const imageForm = (count, fields = {}) => {
  const form = new FormData();
  Object.entries(fields).forEach(([key, value]) => form.append(key, value));
  for (let i = 0; i < count; i += 1) {
    form.append('images', new Blob([PNG_BYTES], { type: 'image/png' }), `photo-${i}.png`);
  }
  return form;
};

const cleanup = async () => {
  const testUser = { email: { endsWith: TEST_EMAIL_DOMAIN } };
  const ofTestProvider = { application: { provider: { user: testUser } } };
  await prisma.portfolioItem.deleteMany({
    where: { contractPortfolio: { contract: ofTestProvider } },
  });
  await prisma.payment.deleteMany({ where: { milestone: ofTestProvider } });
  await prisma.contract.deleteMany({ where: ofTestProvider });
  await prisma.user.deleteMany({ where: testUser });
};

const seedUser = async (key, phone, role) =>
  prisma.user.create({
    data: {
      fname: key,
      lname: 'Phase6',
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
      description: 'Phase 6 plumbing specialist',
      doc_status: ProviderDocStatus.APPROVED,
      trades: { create: [{ trade: trade_types.PLUMBING }] },
      worker: { create: { hourly_rate: 150 } },
    },
  },
});

// Phase 4 flow: post -> apply (one milestone) -> accept; optionally submit + confirm the milestone
const reachContract = async ({ clientCookie, providerCookie, title, complete = true }) => {
  const { post } = await expectData(
    await api('/posts', clientCookie, {
      method: 'POST',
      json: {
        title,
        property_type: 'Apartment',
        location: 'Cairo',
        trades: [{ type: trade_types.PLUMBING, count: 1 }],
      },
    }),
    201
  );

  const { application } = await expectData(
    await api(`/posts/${post.post_id}/applications`, providerCookie, {
      method: 'POST',
      json: {
        bid: 1000,
        start_date: inDays(3),
        duration: '1 week',
        milestones: [{ title: 'All work', amount: 1000, due_date: inDays(7) }],
      },
    }),
    201
  );

  const accepted = await expectData(
    await api(`/applications/${application.app_id}/status`, clientCookie, {
      method: 'PATCH',
      json: { status: ApplicationStatus.ACCEPTED },
    })
  );
  const contractId = accepted.application.contract.c_id;

  if (complete) {
    const milestonePath = `/contracts/${contractId}/milestones/${application.milestones[0].m_id}/status`;
    await expectData(
      await api(milestonePath, providerCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    const completed = await expectData(
      await api(milestonePath, clientCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );
    assert.equal(completed.contract.status, ContractStatus.COMPLETED);
  }
  return contractId;
};

const portfolioObjects = () =>
  [...fakeStorage.store.keys()].filter((key) => key.startsWith('shatably-public/portfolio/'));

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

describe('Phase 6 Trust integration (reviews, ratings & portfolio)', () => {
  let client;
  let provider;
  let clientCookie;
  let provCookie;
  let otherProvCookie;
  let modCookie;
  let firstContract;
  let secondContract;
  let activeContract;

  before(async () => {
    client = await seedUser('client', '01096000001', { client: { create: {} } });
    provider = await seedUser('provider', '01096000002', verifiedProviderRole());
    const otherProvider = await seedUser('otherprov', '01096000003', verifiedProviderRole());
    const moderator = await seedUser('moderator', '01096000004', {
      admin: { create: { role: AdminRole.MODERATOR } },
    });

    clientCookie = await loginAs(client.email);
    provCookie = await loginAs(provider.email);
    otherProvCookie = await loginAs(otherProvider.email);
    modCookie = await loginAs(moderator.email);

    const base = { clientCookie, providerCookie: provCookie };
    firstContract = await reachContract({ ...base, title: 'Kitchen piping' });
    secondContract = await reachContract({ ...base, title: 'Bathroom piping' });
    activeContract = await reachContract({ ...base, title: 'Roof tank', complete: false });
  });

  const avgRating = async () => {
    const row = await prisma.provider.findUnique({ where: { u_id: provider.u_id } });
    return row.avg_rating === null ? null : row.avg_rating.toFixed(2);
  };

  const review = (contractId, json, cookie = clientCookie) =>
    api(`/contracts/${contractId}/review`, cookie, { method: 'POST', json });

  it('creates reviews, keeps avg_rating in sync and hides unpublished reviews', async () => {
    // Before reviewing, the client may review the completed contract only
    const before = await expectData(await api(`/contracts/${firstContract}`, clientCookie));
    assert.equal(before.review, null);
    assert.equal(before.permissions.canReview, true);
    const active = await expectData(await api(`/contracts/${activeContract}`, clientCookie));
    assert.equal(active.permissions.canReview, false);
    assert.equal(await avgRating(), null);

    // 1. 5 stars -> avg 5.00 + NEW_REVIEW notification
    const first = await expectData(
      await review(firstContract, { rating: 5, comment: 'Excellent' }),
      201
    );
    assert.equal(first.review.author.name, 'client P.');
    assert.equal(await avgRating(), '5.00');
    const notifications = await prisma.notification.findMany({
      where: { recipient_id: provider.u_id, type: NotificationType.NEW_REVIEW },
    });
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].link, '/providers/me');

    // 2. 3 stars -> 4.00; unpublishing it -> 5.00
    const second = await expectData(await review(secondContract, { rating: 3 }), 201);
    assert.equal(await avgRating(), '4.00');

    const statusPath = `/reviews/${second.review.r_id}/status`;
    const unpublish = { method: 'PATCH', json: { status: ReviewStatus.UNPUBLISHED } };
    await expectData(await api(statusPath, modCookie, unpublish));
    assert.equal(await avgRating(), '5.00');
    assert.equal((await api(statusPath, modCookie, unpublish)).status, 409);

    const listPath = `/reviews?providerId=${provider.u_id}`;
    const asClient = await expectData(
      await api(`${listPath}&status=${ReviewStatus.UNPUBLISHED}`, clientCookie)
    );
    assert.deepEqual(asClient.items.map((item) => item.r_id), [first.review.r_id]);
    const asAdmin = await expectData(await api(listPath, modCookie));
    assert.equal(asAdmin.meta.total, 2);
    const asSelf = await expectData(await api('/reviews?providerId=me', provCookie));
    assert.equal(asSelf.meta.total, 1);

    // 3. Already reviewed or not completed -> 409; other roles and participants are blocked
    assert.equal((await review(firstContract, { rating: 1 })).status, 409);
    assert.equal((await review(secondContract, { rating: 1 })).status, 409);
    assert.equal((await review(activeContract, { rating: 1 })).status, 409);
    assert.equal((await review(firstContract, { rating: 1 }, provCookie)).status, 403);

    // 5. Contract details: the unpublished review is hidden from the provider only
    const reviewed = await expectData(await api(`/contracts/${firstContract}`, provCookie));
    assert.equal(reviewed.review.rating, 5);
    const hidden = await expectData(await api(`/contracts/${secondContract}`, provCookie));
    assert.equal(hidden.review, null);
    const own = await expectData(await api(`/contracts/${secondContract}`, clientCookie));
    assert.equal(own.review.status, ReviewStatus.UNPUBLISHED);
    assert.equal(own.permissions.canReview, false);

    // Author edit and re-publish both recompute
    const edit = { method: 'PATCH', json: { rating: 4 } };
    await expectData(await api(`/reviews/${first.review.r_id}`, clientCookie, edit));
    assert.equal(await avgRating(), '4.00');
    assert.equal((await api(`/reviews/${first.review.r_id}`, provCookie, edit)).status, 403);

    await expectData(
      await api(statusPath, modCookie, {
        method: 'PATCH',
        json: { status: ReviewStatus.PUBLISHED },
      })
    );
    assert.equal(await avgRating(), '3.50');
  });

  it('runs the portfolio lifecycle: create, edit, add / remove images, delete', async () => {
    const create = (contractId, count, cookie = provCookie) =>
      api('/providers/me/portfolio', cookie, {
        method: 'POST',
        formData: imageForm(count, { contract_id: contractId, title: 'New kitchen' }),
      });

    // 4. Create from a completed contract with 2 images
    const { item } = await expectData(await create(firstContract, 2), 201);
    assert.equal(item.contract_id, firstContract);
    assert.equal(item.description, null);
    assert.equal(item.images.length, 2);
    assert.match(item.images[0].url, /\/shatably-public\/portfolio\/[0-9a-f-]+\.png$/);
    assert.equal(await prisma.portfolioItemImage.count({ where: { pid: item.pid } }), 2);
    assert.equal(
      (await prisma.contractPortfolio.findUnique({ where: { contract_id: firstContract } })).pid,
      item.pid
    );
    assert.equal(portfolioObjects().length, 2);

    assert.equal((await create(firstContract, 1)).status, 409);
    assert.equal((await create(activeContract, 1)).status, 409);
    assert.equal((await create(secondContract, 1, otherProvCookie)).status, 404);
    assert.equal(portfolioObjects().length, 2);

    // Another provider cannot touch the item
    const itemPath = `/providers/me/portfolio/${item.pid}`;
    const imagesPath = `${itemPath}/images`;
    const firstImagePath = `${imagesPath}/${item.images[0].id}`;
    const edit = { method: 'PATCH', json: { title: 'Renovated kitchen', description: 'Two weeks' } };
    const foreign = [
      api(itemPath, otherProvCookie, edit),
      api(itemPath, otherProvCookie, { method: 'DELETE' }),
      api(imagesPath, otherProvCookie, { method: 'POST', formData: imageForm(1) }),
      api(firstImagePath, otherProvCookie, { method: 'DELETE' }),
    ];
    for (const res of await Promise.all(foreign)) assert.equal(res.status, 404);

    // Owner edits the text only
    const edited = await expectData(await api(itemPath, provCookie, edit));
    assert.equal(edited.item.title, 'Renovated kitchen');
    assert.equal(edited.item.description, 'Two weeks');
    assert.equal(edited.item.images.length, 2);

    // 6. Add one image (3), remove one (2), and stay within 10
    const added = await expectData(
      await api(imagesPath, provCookie, { method: 'POST', formData: imageForm(1) }),
      201
    );
    assert.equal(added.item.images.length, 3);
    assert.equal(portfolioObjects().length, 3);

    assert.equal((await api(firstImagePath, provCookie, { method: 'DELETE' })).status, 204);
    assert.equal((await api(firstImagePath, provCookie, { method: 'DELETE' })).status, 404);
    const removedKey = new URL(item.images[0].url).pathname.slice(1);
    assert.equal(fakeStorage.store.has(removedKey), false);
    assert.equal(portfolioObjects().length, 2);

    const tooMany = await api(imagesPath, provCookie, { method: 'POST', formData: imageForm(9) });
    assert.equal(tooMany.status, 409);
    assert.equal(portfolioObjects().length, 2);

    // Public list and profile preview
    const listed = await expectData(await api(`/providers/${provider.u_id}/portfolio`, clientCookie));
    assert.deepEqual(listed.items.map(({ pid }) => pid), [item.pid]);
    assert.equal(listed.items[0].images.length, 2);
    const profile = await expectData(await api('/providers/me', provCookie));
    assert.equal(profile.portfolioCount, 1);
    assert.equal(profile.portfolio[0].pid, item.pid);

    // Deleting the item removes its rows and objects, and frees the contract for a new item
    assert.equal((await api(itemPath, provCookie, { method: 'DELETE' })).status, 204);
    assert.equal(await prisma.portfolioItemImage.count({ where: { pid: item.pid } }), 0);
    assert.equal(
      await prisma.contractPortfolio.count({ where: { contract_id: firstContract } }),
      0
    );
    assert.equal(portfolioObjects().length, 0);
    await expectData(await create(firstContract, 0), 201);
  });
});
