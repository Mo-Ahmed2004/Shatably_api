import { ProviderDocStatus, ReviewStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { createdBetween } from '../utils/dateRange.js';

// Every function takes { from, to } (both optional) and counts only rows created in that period.

// Users
export const usersByStatus = ({ from, to }) =>
  prisma.user.groupBy({ by: ['status'], where: createdBetween(from, to), _count: true });

export const usersByRole = async ({ from, to }) => {
  const period = createdBetween(from, to);
  const [admin, client, provider] = await prisma.$transaction([
    prisma.user.count({ where: { ...period, admin: { isNot: null } } }),
    prisma.user.count({ where: { ...period, client: { isNot: null } } }),
    prisma.user.count({ where: { ...period, provider: { isNot: null } } }),
  ]);
  return { admin, client, provider };
};

// Current snapshot: the admin queue, whatever the period
export const pendingDocsCount = () =>
  prisma.provider.count({ where: { doc_status: ProviderDocStatus.PENDING } });

// Posts, applications & contracts
export const postsByStatus = ({ from, to }) =>
  prisma.jobPost.groupBy({ by: ['status'], where: createdBetween(from, to), _count: true });

// Applications have no timestamp of their own, so the post's date decides the period
export const applicationsByStatus = ({ from, to }) =>
  prisma.jobApplication.groupBy({
    by: ['status'],
    where: { jobPost: createdBetween(from, to) },
    _count: true,
  });

export const contractsByStatus = ({ from, to }) =>
  prisma.contract.groupBy({ by: ['status'], where: createdBetween(from, to), _count: true });

// Payments & money
export const paymentsByStatus = ({ from, to }) =>
  prisma.payment.groupBy({ by: ['status'], where: createdBetween(from, to), _count: true });

// Stored routines (migrations financial_stats & detailed_reports). Always the tagged template,
// so arguments are sent as parameters and never as SQL text. Numeric columns come back as Prisma.Decimal.
export const financialSummary = async ({ from = null, to = null }) => {
  const [summary] =
    await prisma.$queryRaw`CALL get_financial_summary(${from}::timestamp, ${to}::timestamp)`;
  return summary;
};

export const monthlyRevenue = ({ from = null, to = null }) =>
  prisma.$queryRaw`SELECT * FROM get_monthly_revenue(${from}::timestamp, ${to}::timestamp)`;

export const tradeReport = ({
  from = null,
  to = null,
  sortBy = 'total_posts',
  order = 'desc',
}) =>
  prisma.$queryRaw`SELECT * FROM get_trade_report(${from}::timestamp, ${to}::timestamp, ${sortBy}::text, ${order}::text)`;

export const providerPerformanceReport = ({
  from = null,
  to = null,
  sortBy = 'accepted_applications',
  order = 'desc',
}) =>
  prisma.$queryRaw`SELECT * FROM get_provider_performance_report(${from}::timestamp, ${to}::timestamp, ${sortBy}::text, ${order}::text)`;

// Reviews
export const averagePublishedRating = ({ from, to }) =>
  prisma.review.aggregate({
    where: { status: ReviewStatus.PUBLISHED, ...createdBetween(from, to) },
    _avg: { rating: true },
    _count: true,
  });
