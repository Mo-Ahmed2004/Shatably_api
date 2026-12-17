import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  ApplicationStatus,
  ContractStatus,
  MilestoneStatus,
  PaymentStatus,
  ProviderDocStatus,
  UserStatus,
  trade_types,
} from '@prisma/client';
import { setupFakeStorage } from './helpers/fakeStorage.js';
import { ADMIN_ROLES } from '../../src/utils/constants.js';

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

const TEST_EMAIL_DOMAIN = '@phase8.test.shatably.local';
const PASSWORD = 'Password123!';
const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const { SUPER_ADMIN, MODERATOR } = ADMIN_ROLES;

let app;
let prisma;
let connectDB;
let disconnectDB;
let hashPassword;
let statsRepo;
let money;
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

const cleanup = async () => {
  const testUser = { email: { endsWith: TEST_EMAIL_DOMAIN } };
  const ofTestProvider = { application: { provider: { user: testUser } } };
  await prisma.payment.deleteMany({ where: { milestone: ofTestProvider } });
  await prisma.contract.deleteMany({ where: ofTestProvider });
  await prisma.user.deleteMany({ where: testUser });
};

const seedUser = async (key, phone, role) =>
  prisma.user.create({
    data: {
      fname: key,
      lname: 'Phase8',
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
      description: 'Phase 8 plumbing specialist',
      doc_status: ProviderDocStatus.APPROVED,
      trades: { create: [{ trade: trade_types.PLUMBING }] },
      worker: { create: { hourly_rate: 150 } },
    },
  },
});

before(async () => {
  fakeStorage = await setupFakeStorage();

  ({ default: app } = await import('../../src/app.js'));
  ({ default: prisma, connectDB, disconnectDB } = await import('../../src/config/DBconnection.js'));
  ({ hashPassword } = await import('../../src/utils/password.js'));
  statsRepo = await import('../../src/repositories/stats.js');
  money = await import('../../src/utils/money.js');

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

describe('Phase 8 Admin integration (admins, stats & reports)', () => {
  let superAdmin;
  let client;
  let provider;
  let superCookie;
  let clientCookie;
  let provCookie;

  before(async () => {
    superAdmin = await seedUser('super', '01098000001', {
      admin: { create: { role: SUPER_ADMIN } },
    });
    client = await seedUser('client', '01098000002', { client: { create: {} } });
    provider = await seedUser('provider', '01098000003', verifiedProviderRole());

    superCookie = await loginAs(superAdmin.email);
    clientCookie = await loginAs(client.email);
    provCookie = await loginAs(provider.email);
  });

  const setRole = (adminId, role, cookie) =>
    api(`/admin/admins/${adminId}/role`, cookie, { method: 'PATCH', json: { role } });

  it('creates a moderator, keeps moderators out of /admin, and applies role changes immediately', async () => {
    const newAdmin = {
      fname: 'Mona',
      lname: 'Phase8',
      email: `mona${TEST_EMAIL_DOMAIN}`,
      phone_num: '+201098000004',
      city: 'Cairo',
      password: PASSWORD,
      role: MODERATOR,
    };
    const create = (json) => api('/admin/admins', superCookie, { method: 'POST', json });

    // 1. The new moderator can log in and use the shared tabs, but not /admin
    const { admin: moderator } = await expectData(await create(newAdmin), 201);
    assert.equal(moderator.role, MODERATOR);
    assert.equal(moderator.status, UserStatus.ACTIVE);
    assert.equal('password' in moderator, false);
    assert.equal((await create(newAdmin)).status, 409);

    const modCookie = await loginAs(newAdmin.email);
    const me = await expectData(await api('/auth/me', modCookie));
    assert.equal(me.user.admin_role, MODERATOR);
    assert.equal((await api('/users', modCookie)).status, 200);

    const financePaths = ['/admin/stats', '/admin/reports/payments'];
    for (const cookie of [modCookie, clientCookie, provCookie]) {
      for (const path of [...financePaths, '/admin/admins']) {
        assert.equal((await api(path, cookie)).status, 403, path);
      }
    }

    const { items } = await expectData(await api('/admin/admins', superCookie));
    const listed = items.find((item) => item.u_id === moderator.u_id);
    assert.equal(listed.email, newAdmin.email);

    // 2. Role changes apply to the next request with the same cookie. Test files share one database, so
    // the "last active super admin" rule is covered by the unit tests instead.
    assert.equal((await setRole(client.u_id, MODERATOR, superCookie)).status, 404);
    assert.equal((await setRole(moderator.u_id, MODERATOR, superCookie)).status, 409);

    const promoted = await expectData(await setRole(moderator.u_id, SUPER_ADMIN, superCookie));
    assert.equal(promoted.admin.role, SUPER_ADMIN);
    for (const path of financePaths) assert.equal((await api(path, modCookie)).status, 200);

    await expectData(await setRole(superAdmin.u_id, MODERATOR, modCookie));
    for (const path of financePaths) assert.equal((await api(path, superCookie)).status, 403);
    await expectData(await setRole(superAdmin.u_id, SUPER_ADMIN, modCookie));

    // 3. Delete admin: blocks self-delete (403) and non-admin (404), deletes other admin (204) and revokes access immediately
    assert.equal(
      (await api(`/admin/admins/${superAdmin.u_id}`, superCookie, { method: 'DELETE' })).status,
      403
    );
    assert.equal(
      (await api(`/admin/admins/${client.u_id}`, superCookie, { method: 'DELETE' })).status,
      404
    );
    const delRes = await api(`/admin/admins/${moderator.u_id}`, superCookie, { method: 'DELETE' });
    assert.equal(delRes.status, 204);

    // Deleted admin loses access immediately on their existing cookie and disappears from /admin/admins & DB
    assert.equal((await api('/users', modCookie)).status, 403);
    assert.equal((await api('/admin/stats', modCookie)).status, 403);
    const afterDelete = await expectData(await api('/admin/admins', superCookie));
    assert.equal(afterDelete.items.some((item) => item.u_id === moderator.u_id), false);
    assert.equal(await prisma.user.findUnique({ where: { u_id: moderator.u_id } }), null);
  });

  it('counts a verified payment as revenue, clears it on correction, and exports reports', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const period = `from=${today}&to=${inDays(1)}`;

    // Other test files write to the same database at the same time. To assert exact numbers, the test
    // moves its own rows to a year nobody else uses and reads the stats of that year.
    const readStats = async () =>
      expectData(await api('/admin/stats?from=2002-03-01&to=2002-04-30', superCookie));
    const ownFinance = async () => {
      const { totalCollected, totalProviderPayouts, totalRevenue, outstandingRevenue } = (
        await readStats()
      ).finance;
      return { totalCollected, totalProviderPayouts, totalRevenue, outstandingRevenue };
    };

    // Phase 2-5 flow: post -> apply -> accept -> complete -> pay -> verify
    const { post } = await expectData(
      await api('/posts', clientCookie, {
        method: 'POST',
        json: {
          title: 'Kitchen, full renovation',
          property_type: 'Apartment',
          location: 'Cairo',
          trades: [{ type: trade_types.PLUMBING, count: 1 }],
        },
      }),
      201
    );
    const { application } = await expectData(
      await api(`/posts/${post.post_id}/applications`, provCookie, {
        method: 'POST',
        json: {
          bid: 4000,
          start_date: inDays(3),
          duration: '1 week',
          milestones: [{ title: 'All work', amount: 4000, due_date: inDays(7) }],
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
    const milestonePath = `/contracts/${contractId}/milestones/${application.milestones[0].m_id}/status`;
    const setMilestone = async (status, cookie) =>
      expectData(await api(milestonePath, cookie, { method: 'PATCH', json: { status } }));
    await setMilestone(MilestoneStatus.SUBMITTED, provCookie);
    const { milestone } = await setMilestone(MilestoneStatus.COMPLETED, clientCookie);
    const paymentId = milestone.payment.p_id;

    // Due in March but not paid: outstanding only
    const march = new Date('2002-03-10');
    const updatePayment = (data) => prisma.payment.update({ where: { p_id: paymentId }, data });
    await updatePayment({ created_at: march });
    assert.deepEqual(await ownFinance(), {
      totalCollected: '0.00',
      totalProviderPayouts: '0.00',
      totalRevenue: '0.00',
      outstandingRevenue: '400.00',
    });

    const proof = new FormData();
    proof.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'receipt.png');
    await expectData(
      await api(`/payments/${paymentId}/verification`, clientCookie, {
        method: 'POST',
        formData: proof,
      })
    );
    const review = async (json) =>
      expectData(
        await api(`/payments/${paymentId}/status`, superCookie, { method: 'PATCH', json })
      );
    const paidAt = async () =>
      (await prisma.payment.findUnique({ where: { p_id: paymentId } })).paid_at;

    // 3. Verified: paid_at is set and the fee becomes this month's revenue
    assert.equal(await paidAt(), null);
    await review({ status: PaymentStatus.COMPLETED });
    assert.ok(Math.abs(Date.now() - (await paidAt())) < 60_000);

    const { finance: current } = await expectData(await api(`/admin/stats?${period}`, superCookie));
    const thisMonth = current.monthly.find((row) => row.month === today.slice(0, 7));
    assert.ok(Number(thisMonth.revenue) >= 400);

    // Paid in April
    await updatePayment({ paid_at: new Date('2002-04-20') });
    await prisma.jobPost.update({ where: { post_id: post.post_id }, data: { created_at: march } });
    await prisma.contract.update({ where: { c_id: contractId }, data: { created_at: march } });
    const paid = await readStats();
    assert.deepEqual(paid.finance, {
      totalCollected: '4400.00',
      totalProviderPayouts: '4000.00',
      totalRevenue: '400.00',
      outstandingRevenue: '0.00',
      averageRevenuePerMilestone: '400.00',
      averageRevenuePerContract: '400.00',
      averageRevenuePerMonth: '200.00',
      averageContractValue: '4000.00',
      monthly: [
        { month: '2002-03', completedPayments: 0, collected: '0.00', revenue: '0.00' },
        { month: '2002-04', completedPayments: 1, collected: '4400.00', revenue: '400.00' },
      ],
    });
    assert.deepEqual(paid.posts.byStatus, {
      OPEN: 0,
      IN_PROGRESS: 0,
      COMPLETED: 1,
      CANCELLED: 0,
      BANNED: 0,
    });
    assert.equal(paid.contracts.byStatus[ContractStatus.COMPLETED], 1);
    assert.equal(paid.payments.byStatus[PaymentStatus.COMPLETED], 1);
    assert.equal(paid.applications.acceptanceRate, 1);
    assert.deepEqual(paid.users.byRole, { admin: 0, client: 0, provider: 0 });
    assert.deepEqual(paid.reviews, { averageRating: null, count: 0 });

    // 4. Reports: CSV and JSON hold the same payment; every type runs against the database
    const ownYear = 'from=2002-01-01&to=2002-12-31';
    const csvRes = await api(`/admin/reports/payments?${ownYear}&format=csv`, superCookie);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type'), /text\/csv/);
    assert.match(
      csvRes.headers.get('content-disposition'),
      /payments-report-2002-01-01-2002-12-31\.csv/
    );
    const [header, ...lines] = (await csvRes.text()).trim().split('\r\n');
    assert.match(header, /^payment_id,.*,paid_at$/);

    assert.equal(lines.length, 1);
    assert.equal(
      lines[0],
      `${paymentId},${contractId},"Kitchen, full renovation",All work,4000.00,10.00,400.00,4400.00,` +
        'COMPLETED,2002-03-10T00:00:00.000Z,2002-04-20T00:00:00.000Z'
    );

    const rowsOf = async (type, query) =>
      (await expectData(await api(`/admin/reports/${type}?${query}`, superCookie))).rows;
    assert.deepEqual((await rowsOf('payments', ownYear)).map((row) => row.payment_id), [paymentId]);
    assert.deepEqual((await rowsOf('posts', ownYear)).map((row) => row.post_id), [post.post_id]);
    const [contractRow] = await rowsOf('contracts', ownYear);
    assert.equal(contractRow.contract_id, contractId);
    assert.equal(contractRow.value, '4000.00');
    assert.equal(contractRow.provider, 'provider Phase8');
    assert.deepEqual(await rowsOf('users', ownYear), []);
    assert.ok((await rowsOf('users', period)).some((row) => row.user_id === client.u_id));

    // 6. Confirmed payments are final: rejecting a COMPLETED payment returns 409 and preserves paid_at
    const rejectConfirmed = await api(`/payments/${paymentId}/status`, superCookie, {
      method: 'PATCH',
      json: { status: PaymentStatus.REJECTED },
    });
    assert.equal(rejectConfirmed.status, 409);
    assert.ok(await paidAt());
  });

  describe('stored routines (get_financial_summary & get_monthly_revenue)', () => {
    // Another year nobody else uses, so every number is exact
    const at = (value) => new Date(value);
    const YEAR = { from: at('2001-01-01'), to: at('2001-12-31T23:59:59.999Z') };
    const AUTUMN = { from: at('2001-09-01'), to: at('2001-11-30T23:59:59.999Z') };

    const summaryOf = async (period) => {
      const row = await statsRepo.financialSummary(period);
      return Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, value && money.formatMoney(value)])
      );
    };
    const monthsOf = async (period) =>
      (await statsRepo.monthlyRevenue(period)).map((row) => [
        row.month,
        row.completed_payments,
        money.formatMoney(row.revenue),
      ]);

    const seedContract = async ({ bid, created_at, payments }) => {
      const post = await prisma.jobPost.create({
        data: {
          posted_by: client.u_id,
          title: 'Old job',
          property_type: 'Villa',
          location: 'Giza',
          created_at,
        },
      });
      const { app_id } = await prisma.jobApplication.create({
        data: {
          post_id: post.post_id,
          provider_id: provider.u_id,
          bid,
          start_date: created_at,
          duration: '1 month',
          status: ApplicationStatus.ACCEPTED,
          contract: { create: { created_at } },
        },
      });
      for (const { amount, ...payment } of payments) {
        await prisma.milestone.create({
          data: { app_id, title: 'Work', amount, due_date: created_at, payment: { create: payment } },
        });
      }
    };

    const { COMPLETED, UNPAID, REJECTED } = PaymentStatus;
    const september = {
      amount: 4000,
      fee_percent: 10,
      status: COMPLETED,
      created_at: at('2001-09-10'),
    };
    const november = {
      amount: 1000,
      fee_percent: 7.5,
      status: COMPLETED,
      created_at: at('2001-09-20'),
      paid_at: at('2001-11-30T23:59:59.999Z'),
    };

    it('returns zero totals and null averages for a period without data', async () => {
      assert.deepEqual(await summaryOf(AUTUMN), {
        total_collected: '0.00',
        total_provider_payouts: '0.00',
        total_revenue: '0.00',
        outstanding_revenue: '0.00',
        avg_revenue_per_milestone: null,
        avg_revenue_per_contract: null,
        avg_revenue_per_month: '0.00',
        avg_contract_value: null,
      });
      assert.deepEqual(await monthsOf({ to: at('1999-12-31') }), []);
      const noMonths = await summaryOf({ to: at('1999-12-31') });
      assert.equal(noMonths.avg_revenue_per_month, null);
    });

    it('calculates totals, averages and months, including the empty month between', async () => {
      await seedContract({
        bid: 5000,
        created_at: at('2001-08-10'),
        payments: [september, november],
      });

      const summary = await summaryOf(AUTUMN);
      assert.deepEqual(summary, {
        total_collected: '5475.00',
        total_provider_payouts: '5000.00',
        total_revenue: '475.00',
        outstanding_revenue: '0.00',
        avg_revenue_per_milestone: '237.50',
        avg_revenue_per_contract: '475.00',
        avg_revenue_per_month: '158.33',
        avg_contract_value: null, // the contract itself was created in August
      });
      const fees = [september, november].map((p) => money.feeAmount(p.amount, p.fee_percent));
      assert.equal(summary.total_revenue, money.formatMoney(fees[0].add(fees[1])));
      assert.equal((await summaryOf(YEAR)).avg_contract_value, '5000.00');

      // September has no paid_at, so it falls back to created_at; November uses paid_at, to the last ms
      assert.deepEqual(await monthsOf(AUTUMN), [
        ['2001-09', 1, '400.00'],
        ['2001-10', 0, '0.00'],
        ['2001-11', 1, '75.00'],
      ]);
    });

    it('counts unpaid and rejected payments as outstanding only', async () => {
      const unpaid = { fee_percent: 10, created_at: at('2001-11-06') };
      await seedContract({
        bid: 1900,
        created_at: at('2001-11-01'),
        payments: [
          { ...unpaid, amount: 900, status: UNPAID },
          { ...unpaid, amount: 999.95, status: REJECTED },
        ],
      });

      const summary = await summaryOf(AUTUMN);
      assert.equal(summary.outstanding_revenue, '190.00'); // 90.00 + 100.00 (99.995 rounded up)
      assert.equal(summary.total_revenue, '475.00');
      assert.equal(summary.avg_revenue_per_contract, '475.00');
    });

    it('moves revenue to the month it was paid, and back to outstanding after a correction', async () => {
      const row = {
        created_at: september.created_at,
        milestone: { application: { provider_id: provider.u_id } },
      };
      const october = { from: at('2001-10-01'), to: at('2001-10-31T23:59:59.999Z') };
      const inSeptember = { from: at('2001-09-01'), to: at('2001-09-30T23:59:59.999Z') };

      await prisma.payment.updateMany({ where: row, data: { paid_at: at('2001-10-15') } });
      assert.equal((await summaryOf(october)).total_revenue, '400.00');
      assert.equal((await summaryOf(inSeptember)).total_revenue, '0.00');

      await prisma.payment.updateMany({ where: row, data: { status: REJECTED, paid_at: null } });
      assert.equal((await summaryOf(october)).total_revenue, '0.00');
      assert.equal((await summaryOf(inSeptember)).outstanding_revenue, '400.00');
    });
  });

  describe('detailed statistical reports (trades & provider-performance)', () => {
    const YEAR_2003 = 'from=2003-01-01&to=2003-12-31';
    const created2003 = new Date('2003-06-15T12:00:00.000Z');

    it('groups, aggregates and sorts trades and provider-performance via PostgreSQL routines', async () => {
      const providerTwo = await seedUser('provtwo', '01098000009', {
        provider: {
          create: {
            description: 'Phase 8 electrical specialist',
            doc_status: ProviderDocStatus.APPROVED,
            avg_rating: 4.5,
            trades: { create: [{ trade: trade_types.ELECTRICAL }] },
            worker: { create: { hourly_rate: 200 } },
          },
        },
      });
      await prisma.provider.update({
        where: { u_id: provider.u_id },
        data: { avg_rating: 4.8 },
      });

      // Seed 3 posts in 2003:
      // Post 1: PLUMBING (budget 3000) -> provider ACCEPTED (bid 2800, COMPLETED contract) + providerTwo REJECTED (bid 3200)
      // Post 2: PLUMBING + ELECTRICAL (budget 9000) -> provider ACCEPTED (bid 8000, ACTIVE contract)
      // Post 3: PAINTING (budget null) -> no applications
      const post1 = await prisma.jobPost.create({
        data: {
          posted_by: client.u_id,
          title: 'Pipe repair',
          property_type: 'Apartment',
          location: 'Cairo',
          budget: 3000,
          created_at: created2003,
          trades: { create: [{ type: trade_types.PLUMBING, count: 1 }] },
        },
      });
      const post2 = await prisma.jobPost.create({
        data: {
          posted_by: client.u_id,
          title: 'Full flat wiring & plumbing',
          property_type: 'Apartment',
          location: 'Cairo',
          budget: 9000,
          created_at: created2003,
          trades: {
            create: [
              { type: trade_types.PLUMBING, count: 1 },
              { type: trade_types.ELECTRICAL, count: 2 },
            ],
          },
        },
      });
      await prisma.jobPost.create({
        data: {
          posted_by: client.u_id,
          title: 'Living room paint',
          property_type: 'Apartment',
          location: 'Giza',
          budget: null,
          created_at: created2003,
          trades: { create: [{ type: trade_types.PAINTING, count: 1 }] },
        },
      });

      await prisma.jobApplication.create({
        data: {
          post_id: post1.post_id,
          provider_id: provider.u_id,
          bid: 2800,
          start_date: created2003,
          duration: '1 week',
          status: ApplicationStatus.ACCEPTED,
          contract: { create: { status: ContractStatus.COMPLETED, created_at: created2003 } },
        },
      });
      await prisma.jobApplication.create({
        data: {
          post_id: post1.post_id,
          provider_id: providerTwo.u_id,
          bid: 3200,
          start_date: created2003,
          duration: '1 week',
          status: ApplicationStatus.REJECTED,
        },
      });
      await prisma.jobApplication.create({
        data: {
          post_id: post2.post_id,
          provider_id: provider.u_id,
          bid: 8000,
          start_date: created2003,
          duration: '2 weeks',
          status: ApplicationStatus.ACCEPTED,
          contract: { create: { status: ContractStatus.ACTIVE, created_at: created2003 } },
        },
      });

      // 1. Trade Demand & Pricing report (default sort: total_posts DESC)
      const tradesData = await expectData(
        await api(`/admin/reports/trades?${YEAR_2003}`, superCookie)
      );
      assert.deepEqual(tradesData.columns, [
        'trade',
        'total_posts',
        'total_applications',
        'total_contracts',
        'min_budget',
        'max_budget',
        'avg_bid',
      ]);
      assert.deepEqual(tradesData.rows, [
        {
          trade: trade_types.PLUMBING,
          total_posts: 2,
          total_applications: 3,
          total_contracts: 2,
          min_budget: '3000.00',
          max_budget: '9000.00',
          avg_bid: '4666.67',
        },
        {
          trade: trade_types.ELECTRICAL,
          total_posts: 1,
          total_applications: 1,
          total_contracts: 1,
          min_budget: '9000.00',
          max_budget: '9000.00',
          avg_bid: '8000.00',
        },
        {
          trade: trade_types.PAINTING,
          total_posts: 1,
          total_applications: 0,
          total_contracts: 0,
          min_budget: null,
          max_budget: null,
          avg_bid: null,
        },
      ]);

      // Sorting trades by avg_bid DESC (nulls last)
      const tradesByBid = await expectData(
        await api(`/admin/reports/trades?${YEAR_2003}&sortBy=avg_bid&order=desc`, superCookie)
      );
      assert.deepEqual(
        tradesByBid.rows.map((r) => r.trade),
        [trade_types.ELECTRICAL, trade_types.PLUMBING, trade_types.PAINTING]
      );

      // 2. Provider Win & Completion Rate report (default sort: accepted_applications DESC)
      const provData = await expectData(
        await api(`/admin/reports/provider-performance?${YEAR_2003}`, superCookie)
      );
      assert.deepEqual(provData.columns, [
        'provider_name',
        'city',
        'avg_rating',
        'total_applications',
        'accepted_applications',
        'win_rate_pct',
        'completion_rate_pct',
        'avg_accepted_bid',
      ]);
      assert.deepEqual(provData.rows, [
        {
          provider_name: 'provider Phase8',
          city: 'Cairo',
          avg_rating: '4.80',
          total_applications: 2,
          accepted_applications: 2,
          win_rate_pct: '100.00',
          completion_rate_pct: '50.00',
          avg_accepted_bid: '5400.00',
        },
        {
          provider_name: 'provtwo Phase8',
          city: 'Cairo',
          avg_rating: '4.50',
          total_applications: 1,
          accepted_applications: 0,
          win_rate_pct: '0.00',
          completion_rate_pct: null,
          avg_accepted_bid: null,
        },
      ]);

      // Sorting provider-performance by win_rate_pct ASC
      const provAsc = await expectData(
        await api(
          `/admin/reports/provider-performance?${YEAR_2003}&sortBy=win_rate_pct&order=asc`,
          superCookie
        )
      );
      assert.deepEqual(
        provAsc.rows.map((r) => r.provider_name),
        ['provtwo Phase8', 'provider Phase8']
      );

      // CSV export and validation guards
      const tradesCsv = await api(`/admin/reports/trades?${YEAR_2003}&format=csv`, superCookie);
      assert.equal(tradesCsv.status, 200);
      assert.match(tradesCsv.headers.get('content-disposition'), /trades-report-2003-01-01-2003-12-31\.csv/);
      assert.equal(
        (await api(`/admin/reports/trades?${YEAR_2003}&sortBy=win_rate_pct`, superCookie)).status,
        400
      );
      assert.equal(
        (await api(`/admin/reports/users?${YEAR_2003}&sortBy=trade`, superCookie)).status,
        400
      );
    });
  });
});
