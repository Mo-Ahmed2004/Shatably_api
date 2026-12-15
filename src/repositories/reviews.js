import { ReviewStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { toPage } from '../utils/pagination.js';

// Projections
const reviewInclude = {
  contract: {
    select: {
      c_id: true,
      application: {
        select: {
          provider_id: true,
          jobPost: {
            select: {
              post_id: true,
              title: true,
              posted_by: true,
              client: { select: { user: { select: { fname: true, lname: true } } } },
            },
          },
        },
      },
    },
  },
};

// Find / List
export const findById = (r_id, db = prisma) =>
  db.review.findUnique({ where: { r_id }, include: reviewInclude });

export const list = async ({ providerId, status, page, limit }) => {
  const where = {
    ...(status && { status }),
    ...(providerId && { contract: { application: { provider_id: providerId } } }),
  };

  const [items, total] = await prisma.$transaction([
    prisma.review.findMany({
      where,
      include: reviewInclude,
      orderBy: [{ created_at: 'desc' }, { r_id: 'asc' }],
      ...toPage({ page, limit }),
    }),
    prisma.review.count({ where }),
  ]);

  return { items, total };
};

export const averageRatingForProvider = (provider_id, db = prisma) =>
  db.review.aggregate({
    where: { status: ReviewStatus.PUBLISHED, contract: { application: { provider_id } } },
    _avg: { rating: true },
  });

// Create / Update
export const create = ({ contract_id, rating, comment }, db = prisma) =>
  db.review.create({ data: { contract_id, rating, comment }, include: reviewInclude });

export const update = (r_id, data, db = prisma) =>
  db.review.update({ where: { r_id }, data, include: reviewInclude });

// Status guard: count 0 means someone else changed the status first
export const updateStatusGuarded = (r_id, from, to, db = prisma) =>
  db.review.updateMany({ where: { r_id, status: from }, data: { status: to } });
