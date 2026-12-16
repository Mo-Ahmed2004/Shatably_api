import { PaymentStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { createdBetween } from '../utils/dateRange.js';
import { toPage } from '../utils/pagination.js';

// Projections
const paymentInclude = {
  milestone: {
    select: {
      m_id: true,
      title: true,
      amount: true,
      status: true,
      application: {
        select: {
          provider_id: true,
          contract: { select: { c_id: true, status: true } },
          jobPost: { select: { post_id: true, title: true, posted_by: true } },
        },
      },
    },
  },
};

// Find / List
export const findById = (p_id, db = prisma) =>
  db.payment.findUnique({ where: { p_id }, include: paymentInclude });

export const findByMilestoneIds = (milestoneIds, db = prisma) =>
  db.payment.findMany({ where: { milestone_id: { in: milestoneIds } } });

export const list = async ({
  clientId,
  providerId,
  status,
  contractId,
  createdFrom,
  createdTo,
  page,
  limit,
}) => {
  const applicationFilter = {};
  if (clientId) applicationFilter.jobPost = { posted_by: clientId };
  if (providerId) applicationFilter.provider_id = providerId;
  if (contractId) applicationFilter.contract = { c_id: contractId };

  const where = createdBetween(createdFrom, createdTo);
  if (status) where.status = status;
  if (Object.keys(applicationFilter).length > 0) {
    where.milestone = { application: applicationFilter };
  }

  const [items, total] = await prisma.$transaction([
    prisma.payment.findMany({
      where,
      include: paymentInclude,
      orderBy: [{ created_at: 'desc' }, { p_id: 'asc' }],
      ...toPage({ page, limit }),
    }),
    prisma.payment.count({ where }),
  ]);

  return { items, total };
};

// Create / Update
export const create = ({ milestone_id, fee_percent }, db = prisma) =>
  db.payment.create({ data: { milestone_id, fee_percent } });

export const setProofGuarded = (p_id, fromStatuses, verification_img, db = prisma) =>
  db.payment.updateMany({
    where: { p_id, status: { in: fromStatuses } },
    data: { verification_img, status: PaymentStatus.PENDING_VERIFICATION },
  });

export const reviewGuarded = (
  p_id,
  from,
  { status, approved_by_admin_id, paid_at },
  db = prisma
) =>
  db.payment.updateMany({
    where: { p_id, status: from },
    data: { status, approved_by_admin_id, paid_at },
  });
