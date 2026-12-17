import {
  ApplicationStatus,
  ContractStatus,
  JobPostStatus,
  MilestoneStatus,
  PaymentStatus,
  UserStatus,
} from '@prisma/client';
import * as statsRepo from '../repositories/stats.js';
import * as userRepo from '../repositories/users.js';
import * as postRepo from '../repositories/posts.js';
import * as contractRepo from '../repositories/contracts.js';
import * as paymentRepo from '../repositories/payments.js';
import { displayName, resolveUserRole } from './accounts.js';
import {
  DETAILED_REPORT_TYPES,
  REPORT_DEFAULT_SORT,
  REPORT_MAX_ROWS,
  REPORT_SORT_FIELDS,
} from '../utils/constants.js';
import { AppError } from '../utils/customError.js';
import { feeAmount, totalAmount, formatMoney } from '../utils/money.js';
import logger from '../utils/logger.js';

const statsLogger = logger.child({ layer: 'service', module: 'stats' });

// Formatting
const moneyOrNull = (value) =>
  value === null || value === undefined ? null : formatMoney(value);

// groupBy rows -> { EVERY_STATUS: count }, with 0 for the ones that have no rows
const countsByStatus = (statusEnum, groups) => {
  const counts = Object.fromEntries(Object.values(statusEnum).map((status) => [status, 0]));
  groups.forEach((group) => {
    counts[group.status] = group._count;
  });
  return counts;
};

const acceptanceRate = ({ ACCEPTED, REJECTED }) => {
  const decided = ACCEPTED + REJECTED;
  return decided === 0 ? null : Number((ACCEPTED / decided).toFixed(4));
};

// The database does the maths (stored routines); this only renames the columns and formats the money
const formatFinance = (summary, monthly) => ({
  totalCollected: formatMoney(summary.total_collected),
  totalProviderPayouts: formatMoney(summary.total_provider_payouts),
  totalRevenue: formatMoney(summary.total_revenue),
  outstandingRevenue: formatMoney(summary.outstanding_revenue),
  averageRevenuePerMilestone: moneyOrNull(summary.avg_revenue_per_milestone),
  averageRevenuePerContract: moneyOrNull(summary.avg_revenue_per_contract),
  averageRevenuePerMonth: moneyOrNull(summary.avg_revenue_per_month),
  averageContractValue: moneyOrNull(summary.avg_contract_value),
  monthly: monthly.map((row) => ({
    month: row.month,
    completedPayments: row.completed_payments,
    collected: formatMoney(row.collected),
    revenue: formatMoney(row.revenue),
  })),
});

// Stats
export const getStats = async ({ from, to }) => {
  const period = { from, to };
  const [
    usersByRole,
    usersByStatus,
    posts,
    applications,
    contracts,
    payments,
    summary,
    monthly,
    reviews,
    pendingDocs,
  ] = await Promise.all([
    statsRepo.usersByRole(period),
    statsRepo.usersByStatus(period),
    statsRepo.postsByStatus(period),
    statsRepo.applicationsByStatus(period),
    statsRepo.contractsByStatus(period),
    statsRepo.paymentsByStatus(period),
    statsRepo.financialSummary(period),
    statsRepo.monthlyRevenue(period),
    statsRepo.averagePublishedRating(period),
    statsRepo.pendingDocsCount(),
  ]);

  const applicationCounts = countsByStatus(ApplicationStatus, applications);
  statsLogger.debug(period, 'Admin stats calculated');

  return {
    period: { from: from ?? null, to: to ?? null },
    users: { byRole: usersByRole, byStatus: countsByStatus(UserStatus, usersByStatus) },
    posts: { byStatus: countsByStatus(JobPostStatus, posts) },
    applications: {
      byStatus: applicationCounts,
      acceptanceRate: acceptanceRate(applicationCounts),
    },
    contracts: { byStatus: countsByStatus(ContractStatus, contracts) },
    payments: { byStatus: countsByStatus(PaymentStatus, payments) },
    finance: formatFinance(summary, monthly),
    reviews: {
      averageRating: reviews._avg.rating?.toFixed(2) ?? null,
      count: reviews._count,
    },
    docs: { pending: pendingDocs },
  };
};

// Reports
// { column: (row) => value } for each report type; the key order is the column order
const REPORT_COLUMNS = Object.freeze({
  users: {
    user_id: (user) => user.u_id,
    first_name: (user) => user.fname,
    last_name: (user) => user.lname,
    email: (user) => user.email,
    phone_num: (user) => user.phone_num,
    city: (user) => user.city,
    role: resolveUserRole,
    admin_role: (user) => user.admin?.role ?? null,
    status: (user) => user.status,
    created_at: (user) => user.created_at,
  },
  posts: {
    post_id: (post) => post.post_id,
    title: (post) => post.title,
    client: (post) => displayName(post.client?.user),
    property_type: (post) => post.property_type,
    location: (post) => post.location,
    trades: (post) => post.trades.map(({ type, count }) => `${type} x${count}`).join('; '),
    budget: (post) => moneyOrNull(post.budget),
    status: (post) => post.status,
    created_at: (post) => post.created_at,
  },
  contracts: {
    contract_id: (contract) => contract.c_id,
    post_title: ({ application }) => application.jobPost.title,
    client: ({ application }) => displayName(application.jobPost.client?.user),
    provider: ({ application }) => displayName(application.provider?.user),
    value: ({ application }) => formatMoney(application.bid),
    milestones_completed: ({ application }) =>
      application.milestones.filter((m) => m.status === MilestoneStatus.COMPLETED).length,
    milestones_total: ({ application }) => application.milestones.length,
    status: (contract) => contract.status,
    created_at: (contract) => contract.created_at,
  },
  payments: {
    payment_id: (payment) => payment.p_id,
    contract_id: ({ milestone }) => milestone.application.contract?.c_id ?? null,
    post_title: ({ milestone }) => milestone.application.jobPost.title,
    milestone: ({ milestone }) => milestone.title,
    amount: ({ milestone }) => formatMoney(milestone.amount),
    fee_percent: (payment) => formatMoney(payment.fee_percent),
    fee: ({ milestone, fee_percent }) => formatMoney(feeAmount(milestone.amount, fee_percent)),
    total: ({ milestone, fee_percent }) => formatMoney(totalAmount(milestone.amount, fee_percent)),
    status: (payment) => payment.status,
    created_at: (payment) => payment.created_at,
    paid_at: (payment) => payment.paid_at,
  },
  trades: {
    trade: (row) => row.trade,
    total_posts: (row) => row.total_posts,
    total_applications: (row) => row.total_applications,
    total_contracts: (row) => row.total_contracts,
    min_budget: (row) => moneyOrNull(row.min_budget),
    max_budget: (row) => moneyOrNull(row.max_budget),
    avg_bid: (row) => moneyOrNull(row.avg_bid),
  },
  'provider-performance': {
    provider_name: (row) => row.provider_name,
    city: (row) => row.city,
    avg_rating: (row) => moneyOrNull(row.avg_rating),
    total_applications: (row) => row.total_applications,
    accepted_applications: (row) => row.accepted_applications,
    win_rate_pct: (row) => moneyOrNull(row.win_rate_pct),
    completion_rate_pct: (row) => moneyOrNull(row.completion_rate_pct),
    avg_accepted_bid: (row) => moneyOrNull(row.avg_accepted_bid),
  },
});

const REPORT_REPOS = Object.freeze({
  users: userRepo,
  posts: postRepo,
  contracts: contractRepo,
  payments: paymentRepo,
});

const DETAILED_REPORT_FETCHERS = Object.freeze({
  trades: statsRepo.tradeReport,
  'provider-performance': statsRepo.providerPerformanceReport,
});

const resolveDetailedSort = (type, { sortBy, order }) => {
  const allowedFields = REPORT_SORT_FIELDS[type];
  if (sortBy && !allowedFields.includes(sortBy)) {
    throw new AppError(`sortBy for ${type} must be one of: ${allowedFields.join(', ')}`, 400);
  }
  const defaults = REPORT_DEFAULT_SORT[type];
  return {
    sortBy: sortBy ?? defaults.sortBy,
    order: order ?? defaults.order,
  };
};

export const getReport = async (viewer, type, { from, to, sortBy, order } = {}) => {
  let items;
  let total;

  if (DETAILED_REPORT_FETCHERS[type]) {
    const sort = resolveDetailedSort(type, { sortBy, order });
    items = await DETAILED_REPORT_FETCHERS[type]({ from, to, ...sort });
    total = items.length;
  } else {
    if (sortBy !== undefined || order !== undefined) {
      throw new AppError(
        `Sorting is only supported for detailed reports: ${DETAILED_REPORT_TYPES.join(', ')}`,
        400
      );
    }
    ({ items, total } = await REPORT_REPOS[type].list({
      createdFrom: from,
      createdTo: to,
      page: 1,
      limit: REPORT_MAX_ROWS,
    }));
  }

  if (total > REPORT_MAX_ROWS) {
    statsLogger.warn({ adminId: viewer.u_id, type, from, to, total }, 'Report blocked: too many rows');
    throw new AppError('Report too large: narrow the date range', 400);
  }

  const entries = Object.entries(REPORT_COLUMNS[type]);
  // Reports contain personal and financial data, so each export is logged
  statsLogger.info(
    { adminId: viewer.u_id, type, from, to, sortBy, order, rows: total },
    'Admin report generated'
  );

  return {
    columns: entries.map(([column]) => column),
    rows: items.map((item) =>
      Object.fromEntries(entries.map(([column, read]) => [column, read(item)]))
    ),
  };
};
