import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  AdminRole,
  ApplicationStatus,
  ContractStatus,
  JobPostStatus,
  MilestoneStatus,
  PaymentStatus,
  Prisma,
  UserStatus,
  trade_types,
} from '@prisma/client';
import { REPORT_MAX_ROWS, ROLES } from '../../src/utils/constants.js';

const FLAT_REPORT_TYPES = ['users', 'posts', 'contracts', 'payments'];

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockStatsRepo = {
  usersByRole: mock.fn(),
  usersByStatus: mock.fn(),
  postsByStatus: mock.fn(),
  applicationsByStatus: mock.fn(),
  contractsByStatus: mock.fn(),
  paymentsByStatus: mock.fn(),
  financialSummary: mock.fn(),
  monthlyRevenue: mock.fn(),
  tradeReport: mock.fn(),
  providerPerformanceReport: mock.fn(),
  averagePublishedRating: mock.fn(),
  pendingDocsCount: mock.fn(),
};

const listMocks = Object.fromEntries(FLAT_REPORT_TYPES.map((type) => [type, mock.fn()]));

let statsService;

before(async () => {
  mock.module('../../src/repositories/stats.js', { exports: mockStatsRepo });
  FLAT_REPORT_TYPES.forEach((type) =>
    mock.module(`../../src/repositories/${type}.js`, { exports: { list: listMocks[type] } })
  );

  statsService = await import('../../src/services/stats.js');
});

const dec = (value) => new Prisma.Decimal(value);
const viewer = { u_id: 'super-1', role: ROLES.ADMIN };
const from = new Date('2026-11-01T00:00:00.000Z');
const to = new Date('2026-12-31T23:59:59.999Z');

const emptySummary = {
  total_collected: dec(0),
  total_provider_payouts: dec(0),
  total_revenue: dec(0),
  outstanding_revenue: dec(0),
  avg_revenue_per_milestone: null,
  avg_revenue_per_contract: null,
  avg_revenue_per_month: null,
  avg_contract_value: null,
};

const mockEmptyPlatform = () => {
  const returns = (fn, value) => fn.mock.mockImplementation(async () => value);
  returns(mockStatsRepo.usersByRole, { admin: 1, client: 0, provider: 0 });
  returns(mockStatsRepo.usersByStatus, []);
  returns(mockStatsRepo.postsByStatus, []);
  returns(mockStatsRepo.applicationsByStatus, []);
  returns(mockStatsRepo.contractsByStatus, []);
  returns(mockStatsRepo.paymentsByStatus, []);
  returns(mockStatsRepo.financialSummary, emptySummary);
  returns(mockStatsRepo.monthlyRevenue, []);
  returns(mockStatsRepo.tradeReport, []);
  returns(mockStatsRepo.providerPerformanceReport, []);
  returns(mockStatsRepo.averagePublishedRating, { _avg: { rating: null }, _count: 0 });
  returns(mockStatsRepo.pendingDocsCount, 0);
};

describe('statsService', () => {
  beforeEach(() => {
    Object.values({ ...mockStatsRepo, ...listMocks }).forEach((fn) => fn.mock.resetCalls());
    mockEmptyPlatform();
  });

  describe('getStats', () => {
    it('fills missing statuses with 0 and keeps empty averages null', async () => {
      const stats = await statsService.getStats({});

      assert.deepEqual(stats, {
        period: { from: null, to: null },
        users: {
          byRole: { admin: 1, client: 0, provider: 0 },
          byStatus: { ACTIVE: 0, BANNED: 0, SUSPENDED: 0 },
        },
        posts: {
          byStatus: { OPEN: 0, IN_PROGRESS: 0, COMPLETED: 0, CANCELLED: 0, BANNED: 0 },
        },
        applications: {
          byStatus: { PENDING: 0, ACCEPTED: 0, REJECTED: 0, WITHDRAWN: 0 },
          acceptanceRate: null,
        },
        contracts: { byStatus: { ACTIVE: 0, COMPLETED: 0, TERMINATED: 0 } },
        payments: {
          byStatus: { UNPAID: 0, PENDING_VERIFICATION: 0, COMPLETED: 0, REJECTED: 0 },
        },
        finance: {
          totalCollected: '0.00',
          totalProviderPayouts: '0.00',
          totalRevenue: '0.00',
          outstandingRevenue: '0.00',
          averageRevenuePerMilestone: null,
          averageRevenuePerContract: null,
          averageRevenuePerMonth: null,
          averageContractValue: null,
          monthly: [],
        },
        reviews: { averageRating: null, count: 0 },
        docs: { pending: 0 },
      });
    });

    it('passes the period to every query and formats counts, rates and money', async () => {
      mockStatsRepo.usersByStatus.mock.mockImplementation(async () => [
        { status: UserStatus.ACTIVE, _count: 7 },
      ]);
      mockStatsRepo.applicationsByStatus.mock.mockImplementation(async () => [
        { status: ApplicationStatus.ACCEPTED, _count: 2 },
        { status: ApplicationStatus.REJECTED, _count: 1 },
        { status: ApplicationStatus.PENDING, _count: 9 },
      ]);
      mockStatsRepo.financialSummary.mock.mockImplementation(async () => ({
        ...emptySummary,
        total_collected: dec('5475'),
        total_provider_payouts: dec('5000'),
        total_revenue: dec('475'),
        avg_revenue_per_milestone: dec('237.5'),
      }));
      mockStatsRepo.monthlyRevenue.mock.mockImplementation(async () => [
        { month: '2026-11', completed_payments: 2, collected: dec('5475'), revenue: dec('475') },
        { month: '2026-12', completed_payments: 0, collected: dec(0), revenue: dec(0) },
      ]);
      mockStatsRepo.averagePublishedRating.mock.mockImplementation(async () => ({
        _avg: { rating: 4.333333 },
        _count: 3,
      }));

      const stats = await statsService.getStats({ from, to });

      const {
        pendingDocsCount,
        tradeReport: _tradeReport,
        providerPerformanceReport: _providerPerformanceReport,
        ...periodQueries
      } = mockStatsRepo;
      Object.entries(periodQueries).forEach(([name, fn]) => {
        assert.deepEqual(fn.mock.calls[0].arguments, [{ from, to }], name);
      });
      assert.deepEqual(pendingDocsCount.mock.calls[0].arguments, []);

      assert.deepEqual(stats.period, { from, to });
      assert.deepEqual(stats.users.byStatus, { ACTIVE: 7, BANNED: 0, SUSPENDED: 0 });
      assert.equal(stats.applications.acceptanceRate, 0.6667);
      assert.equal(stats.finance.totalCollected, '5475.00');
      assert.equal(stats.finance.totalRevenue, '475.00');
      assert.equal(stats.finance.averageRevenuePerMilestone, '237.50');
      assert.equal(stats.finance.averageRevenuePerContract, null);
      assert.deepEqual(stats.finance.monthly, [
        { month: '2026-11', completedPayments: 2, collected: '5475.00', revenue: '475.00' },
        { month: '2026-12', completedPayments: 0, collected: '0.00', revenue: '0.00' },
      ]);
      assert.deepEqual(stats.reviews, { averageRating: '4.33', count: 3 });
    });
  });

  describe('getReport', () => {
    const created_at = new Date('2026-11-05T00:00:00Z');
    const user = { fname: 'Ali', lname: 'Hassan' };

    const reportOf = async (type, item) => {
      listMocks[type].mock.mockImplementationOnce(async () => ({ items: [item], total: 1 }));
      const { columns, rows } = await statsService.getReport(viewer, type, { from, to });
      assert.deepEqual(Object.keys(rows[0]), columns);
      return rows[0];
    };

    it('asks the matching list repository for the period, up to the row limit', async () => {
      for (const type of FLAT_REPORT_TYPES) {
        listMocks[type].mock.mockImplementationOnce(async () => ({ items: [], total: 0 }));
        const { columns, rows } = await statsService.getReport(viewer, type, { from, to });
        assert.ok(columns.length > 0);
        assert.deepEqual(rows, []);
        assert.deepEqual(listMocks[type].mock.calls[0].arguments, [
          { createdFrom: from, createdTo: to, page: 1, limit: REPORT_MAX_ROWS },
        ]);
      }
    });

    it('rejects sorting parameters on flat entity reports', async () => {
      await assert.rejects(() => statsService.getReport(viewer, 'users', { sortBy: 'trade' }), {
        statusCode: 400,
        message: 'Sorting is only supported for detailed reports: trades, provider-performance',
      });
      await assert.rejects(() => statsService.getReport(viewer, 'payments', { order: 'asc' }), {
        statusCode: 400,
        message: 'Sorting is only supported for detailed reports: trades, provider-performance',
      });
    });

    it('returns 400 when there are more rows than the limit, and allows exactly the limit', async () => {
      const total = REPORT_MAX_ROWS + 1;
      listMocks.users.mock.mockImplementationOnce(async () => ({ items: [], total }));
      await assert.rejects(() => statsService.getReport(viewer, 'users', {}), {
        statusCode: 400,
        message: 'Report too large: narrow the date range',
      });

      listMocks.users.mock.mockImplementationOnce(async () => ({
        items: [],
        total: REPORT_MAX_ROWS,
      }));
      await statsService.getReport(viewer, 'users', {});
    });

    it('flattens users', async () => {
      const row = await reportOf('users', {
        u_id: 'u-1',
        ...user,
        email: 'a@b.c',
        phone_num: '010',
        city: 'Cairo',
        status: UserStatus.ACTIVE,
        created_at,
        admin: { role: AdminRole.MODERATOR },
        client: null,
        provider: null,
      });
      assert.equal(row.role, ROLES.ADMIN);
      assert.equal(row.admin_role, AdminRole.MODERATOR);
      assert.equal(row.last_name, 'Hassan');
    });

    it('flattens posts, joining the trades', async () => {
      const row = await reportOf('posts', {
        post_id: 'p-1',
        title: 'Kitchen',
        property_type: 'Apartment',
        location: 'Cairo',
        budget: null,
        status: JobPostStatus.OPEN,
        created_at,
        trades: [
          { type: trade_types.PLUMBING, count: 2 },
          { type: trade_types.TILING, count: 1 },
        ],
        client: { user },
      });
      assert.equal(row.trades, 'PLUMBING x2; TILING x1');
      assert.equal(row.client, 'Ali Hassan');
      assert.equal(row.budget, null);
    });

    it('flattens contracts with their value and progress', async () => {
      const row = await reportOf('contracts', {
        c_id: 'c-1',
        status: ContractStatus.ACTIVE,
        created_at,
        application: {
          bid: dec('5000'),
          jobPost: { title: 'Kitchen', client: { user } },
          provider: { user: { fname: 'Sara', lname: 'Omar' } },
          milestones: [{ status: MilestoneStatus.COMPLETED }, { status: MilestoneStatus.PENDING }],
        },
      });
      assert.equal(row.provider, 'Sara Omar');
      assert.equal(row.value, '5000.00');
      assert.equal(row.milestones_completed, 1);
      assert.equal(row.milestones_total, 2);
    });

    it('flattens payments with fee, total and paid_at, and never the proof image', async () => {
      const paid_at = new Date('2026-12-02T00:00:00Z');
      const row = await reportOf('payments', {
        p_id: 'pay-1',
        fee_percent: dec('7.5'),
        status: PaymentStatus.COMPLETED,
        created_at,
        paid_at,
        verification_img: 'payment-proofs/secret.png',
        milestone: {
          title: 'Piping',
          amount: dec('1000'),
          application: { contract: { c_id: 'c-1' }, jobPost: { title: 'Kitchen' } },
        },
      });
      assert.deepEqual(row, {
        payment_id: 'pay-1',
        contract_id: 'c-1',
        post_title: 'Kitchen',
        milestone: 'Piping',
        amount: '1000.00',
        fee_percent: '7.50',
        fee: '75.00',
        total: '1075.00',
        status: PaymentStatus.COMPLETED,
        created_at,
        paid_at,
      });
    });

    it('generates the grouped trades report with default and custom sorting, formatting money or null', async () => {
      mockStatsRepo.tradeReport.mock.mockImplementationOnce(async () => [
        {
          trade: trade_types.PLUMBING,
          total_posts: 12,
          total_applications: 28,
          total_contracts: 9,
          min_budget: dec('1500'),
          max_budget: dec('18000'),
          avg_bid: dec('6420.5'),
        },
        {
          trade: trade_types.TILING,
          total_posts: 2,
          total_applications: 0,
          total_contracts: 0,
          min_budget: null,
          max_budget: null,
          avg_bid: null,
        },
      ]);

      const result = await statsService.getReport(viewer, 'trades', { from, to });
      assert.deepEqual(mockStatsRepo.tradeReport.mock.calls[0].arguments, [
        { from, to, sortBy: 'total_posts', order: 'desc' },
      ]);
      assert.deepEqual(result.columns, [
        'trade',
        'total_posts',
        'total_applications',
        'total_contracts',
        'min_budget',
        'max_budget',
        'avg_bid',
      ]);
      assert.deepEqual(result.rows, [
        {
          trade: trade_types.PLUMBING,
          total_posts: 12,
          total_applications: 28,
          total_contracts: 9,
          min_budget: '1500.00',
          max_budget: '18000.00',
          avg_bid: '6420.50',
        },
        {
          trade: trade_types.TILING,
          total_posts: 2,
          total_applications: 0,
          total_contracts: 0,
          min_budget: null,
          max_budget: null,
          avg_bid: null,
        },
      ]);

      mockStatsRepo.tradeReport.mock.mockImplementationOnce(async () => []);
      await statsService.getReport(viewer, 'trades', { sortBy: 'avg_bid', order: 'asc' });
      assert.deepEqual(mockStatsRepo.tradeReport.mock.calls[1].arguments, [
        { from: undefined, to: undefined, sortBy: 'avg_bid', order: 'asc' },
      ]);
    });

    it('generates the provider-performance report without exposing UUIDs and formats decimals/nulls', async () => {
      mockStatsRepo.providerPerformanceReport.mock.mockImplementationOnce(async () => [
        {
          provider_name: 'Ahmed Hassan',
          city: 'Cairo',
          avg_rating: dec('4.75'),
          total_applications: 20,
          accepted_applications: 8,
          win_rate_pct: dec('40'),
          completion_rate_pct: dec('87.5'),
          avg_accepted_bid: dec('5200'),
        },
        {
          provider_name: 'New Worker',
          city: 'Giza',
          avg_rating: null,
          total_applications: 3,
          accepted_applications: 0,
          win_rate_pct: dec('0'),
          completion_rate_pct: null,
          avg_accepted_bid: null,
        },
      ]);

      const result = await statsService.getReport(viewer, 'provider-performance', { from, to });
      assert.deepEqual(mockStatsRepo.providerPerformanceReport.mock.calls[0].arguments, [
        { from, to, sortBy: 'accepted_applications', order: 'desc' },
      ]);
      assert.deepEqual(result.columns, [
        'provider_name',
        'city',
        'avg_rating',
        'total_applications',
        'accepted_applications',
        'win_rate_pct',
        'completion_rate_pct',
        'avg_accepted_bid',
      ]);
      assert.equal(result.columns.includes('u_id'), false);
      assert.deepEqual(result.rows, [
        {
          provider_name: 'Ahmed Hassan',
          city: 'Cairo',
          avg_rating: '4.75',
          total_applications: 20,
          accepted_applications: 8,
          win_rate_pct: '40.00',
          completion_rate_pct: '87.50',
          avg_accepted_bid: '5200.00',
        },
        {
          provider_name: 'New Worker',
          city: 'Giza',
          avg_rating: null,
          total_applications: 3,
          accepted_applications: 0,
          win_rate_pct: '0.00',
          completion_rate_pct: null,
          avg_accepted_bid: null,
        },
      ]);
    });

    it('rejects mismatched sortBy fields between detailed report types', async () => {
      await assert.rejects(
        () => statsService.getReport(viewer, 'trades', { sortBy: 'win_rate_pct' }),
        {
          statusCode: 400,
          message:
            'sortBy for trades must be one of: trade, total_posts, total_applications, total_contracts, min_budget, max_budget, avg_bid',
        }
      );

      await assert.rejects(
        () => statsService.getReport(viewer, 'provider-performance', { sortBy: 'trade' }),
        {
          statusCode: 400,
          message:
            'sortBy for provider-performance must be one of: provider_name, city, avg_rating, total_applications, accepted_applications, win_rate_pct, completion_rate_pct, avg_accepted_bid',
        }
      );
    });
  });
});
