import { JobPostStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { createdBetween } from '../utils/dateRange.js';
import { toPage } from '../utils/pagination.js';

// Projections
// photo_url holds the storage object KEY; the service turns it into a public URL.
const postInclude = {
  trades: { select: { type: true, count: true } },
  photos: { select: { id: true, photo_url: true } },
  client: { select: { user: { select: { u_id: true, fname: true, lname: true, city: true } } } },
};

const SORT_ORDER = Object.freeze({
  newest: [{ created_at: 'desc' }],
  budget_high: [{ budget: { sort: 'desc', nulls: 'last' } }, { created_at: 'desc' }],
  budget_low: [{ budget: { sort: 'asc', nulls: 'last' } }, { created_at: 'desc' }],
});

const sortToOrderBy = (sort) => SORT_ORDER[sort] ?? SORT_ORDER.newest;

// Find / List
export const findById = (post_id, db = prisma) =>
  db.jobPost.findUnique({ where: { post_id }, include: postInclude });

export const list = async ({
  postedBy,
  statuses,
  trade,
  city,
  property_type,
  minBudget,
  maxBudget,
  q,
  createdFrom,
  createdTo,
  sort,
  page,
  limit,
}) => {
  const conditions = [];

  if (postedBy) conditions.push({ posted_by: postedBy });
  if (statuses) conditions.push({ status: { in: statuses } });
  if (trade) conditions.push({ trades: { some: { type: trade } } });
  if (city) conditions.push({ location: { contains: city, mode: 'insensitive' } });
  if (property_type) {
    conditions.push({ property_type: { equals: property_type, mode: 'insensitive' } });
  }
  if (minBudget !== undefined) conditions.push({ budget: { gte: minBudget } });
  if (maxBudget !== undefined) conditions.push({ budget: { lte: maxBudget } });
  if (createdFrom || createdTo) conditions.push(createdBetween(createdFrom, createdTo));
  if (q) {
    conditions.push({
      OR: [
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ],
    });
  }

  const where = conditions.length > 0 ? { AND: conditions } : {};

  const [items, total] = await prisma.$transaction([
    prisma.jobPost.findMany({
      where,
      include: postInclude,
      orderBy: sortToOrderBy(sort),
      ...toPage({ page, limit }),
    }),
    prisma.jobPost.count({ where }),
  ]);

  return { items, total };
};

// Candidates for GET /posts/recommended (ranking happens in the policy, never here)
export const listOpenByTrades = ({ trades, excludePostIds = [] }, db = prisma) =>
  db.jobPost.findMany({
    where: {
      status: JobPostStatus.OPEN,
      trades: { some: { type: { in: trades } } },
      post_id: { notIn: excludePostIds },
    },
    include: postInclude,
    orderBy: { created_at: 'desc' },
    take: 100,
  });

export const countPhotos = (post_id, db = prisma) => db.jobPostPhoto.count({ where: { post_id } });

export const findPhoto = (id, db = prisma) => db.jobPostPhoto.findUnique({ where: { id } });

// Create / Update
// Nested create in one call (same style as createProvider in repositories/auth.js)
export const create = ({ posted_by, data, trades, photoUrls = [] }, db = prisma) =>
  db.jobPost.create({
    data: {
      ...data,
      posted_by,
      trades: { create: trades },
      photos: { create: photoUrls.map((photo_url) => ({ photo_url })) },
    },
    include: postInclude,
  });

const applyUpdate = async (tx, post_id, { data, trades }) => {
  if (data && Object.keys(data).length > 0) {
    await tx.jobPost.update({ where: { post_id }, data });
  }

  if (trades !== undefined) {
    await tx.jobPostTrade.deleteMany({ where: { post_id } });
    await tx.jobPostTrade.createMany({
      data: trades.map(({ type, count }) => ({ post_id, type, count })),
    });
  }

  return findById(post_id, tx);
};

// Replacing trades is a multi-step write, so it runs in its own transaction unless the caller passes one
export const update = (post_id, payload, db = prisma) => {
  if (db === prisma) {
    return prisma.$transaction((tx) => applyUpdate(tx, post_id, payload));
  }
  return applyUpdate(db, post_id, payload);
};

// Status guard: count 0 means someone else changed the status first
export const updateStatusGuarded = (post_id, from, to, db = prisma) =>
  db.jobPost.updateMany({ where: { post_id, status: from }, data: { status: to } });

// Photos
export const addPhotos = (post_id, photoUrls, db = prisma) =>
  db.jobPostPhoto.createMany({ data: photoUrls.map((photo_url) => ({ post_id, photo_url })) });

export const deletePhoto = (id, db = prisma) => db.jobPostPhoto.delete({ where: { id } });
