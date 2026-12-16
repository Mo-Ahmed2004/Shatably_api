import { ContractStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { createdBetween } from '../utils/dateRange.js';
import { toPage } from '../utils/pagination.js';

// Projections
const nameUserSelect = { u_id: true, fname: true, lname: true };
const contactUserSelect = { ...nameUserSelect, phone_num: true, email: true };

const contractListInclude = {
  application: {
    select: {
      app_id: true,
      bid: true,
      provider_id: true,
      jobPost: {
        select: {
          post_id: true,
          title: true,
          posted_by: true,
          client: { select: { user: { select: nameUserSelect } } },
        },
      },
      provider: {
        select: {
          user: { select: nameUserSelect },
        },
      },
      milestones: { select: { status: true } },
    },
  },
};

const contractDetailsInclude = {
  application: {
    select: {
      app_id: true,
      bid: true,
      start_date: true,
      duration: true,
      provider_id: true,
      jobPost: {
        select: {
          post_id: true,
          title: true,
          posted_by: true,
          status: true,
          client: { select: { user: { select: contactUserSelect } } },
        },
      },
      provider: {
        select: {
          user: { select: contactUserSelect },
        },
      },
      milestones: {
        orderBy: { due_date: 'asc' },
        include: { payment: true },
      },
    },
  },
  review: {
    select: { r_id: true, rating: true, comment: true, status: true, created_at: true },
  },
};

// Find / List
export const findDetails = (c_id, db = prisma) =>
  db.contract.findUnique({ where: { c_id }, include: contractDetailsInclude });

export const list = async ({
  clientId,
  providerId,
  status,
  createdFrom,
  createdTo,
  page,
  limit,
}) => {
  const where = {
    ...(status && { status }),
    ...createdBetween(createdFrom, createdTo),
    ...((clientId || providerId) && {
      application: {
        ...(providerId && { provider_id: providerId }),
        ...(clientId && { jobPost: { posted_by: clientId } }),
      },
    }),
  };

  const [items, total] = await prisma.$transaction([
    prisma.contract.findMany({
      where,
      include: contractListInclude,
      orderBy: [{ created_at: 'desc' }, { c_id: 'asc' }],
      ...toPage({ page, limit }),
    }),
    prisma.contract.count({ where }),
  ]);

  return { items, total };
};

// Portfolio: the provider's own contract, with its portfolio item (if any)
export const findForProvider = (c_id, provider_id, db = prisma) =>
  db.contract.findFirst({
    where: { c_id, application: { provider_id } },
    select: { c_id: true, status: true, contractPortfolio: { select: { pid: true } } },
  });

export const countActiveOrIncompleteForPost = (post_id, db = prisma) =>
  db.contract.count({
    where: {
      application: { post_id },
      status: { not: ContractStatus.COMPLETED },
    },
  });

export const existsBetween = (clientId, providerId, db = prisma) =>
  db.contract
    .count({
      where: {
        application: {
          provider_id: providerId,
          jobPost: { posted_by: clientId },
        },
      },
    })
    .then((n) => n > 0);

// Create / Update
export const create = ({ app_id }, db = prisma) => db.contract.create({ data: { app_id } });

// Status guard: count 0 means someone else changed the status first
export const updateStatusGuarded = (c_id, from, to, db = prisma) =>
  db.contract.updateMany({ where: { c_id, status: from }, data: { status: to } });
