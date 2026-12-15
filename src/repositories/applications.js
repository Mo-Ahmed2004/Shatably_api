import { ApplicationStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { toPage } from '../utils/pagination.js';
import { providerSummarySelect } from './providers.js';

// Created in Phase 2 (posts side effects), extended in Phase 3 (hiring).

// Projections
const applicationInclude = {
  jobPost: { select: { post_id: true, title: true, status: true, posted_by: true } },
  provider: { select: providerSummarySelect },
  milestones: {
    select: { m_id: true, title: true, description: true, amount: true, due_date: true, status: true },
    orderBy: { due_date: 'asc' },
  },
  contract: { select: { c_id: true, status: true } },
};

// Applications have no created_at column: newest posts first, then a stable tie-break for paging
const listOrder = [{ jobPost: { created_at: 'desc' } }, { app_id: 'asc' }];

// Find / List
export const findByPostAndProvider = (post_id, provider_id, db = prisma) =>
  db.jobApplication.findUnique({
    where: { post_id_provider_id: { post_id, provider_id } },
    include: applicationInclude,
  });

export const findWithPost = (app_id, db = prisma) =>
  db.jobApplication.findUnique({ where: { app_id }, include: applicationInclude });

export const list = async ({ providerId, postedBy, status, postId, page, limit }) => {
  const where = {
    ...(providerId && { provider_id: providerId }),
    ...(postedBy && { jobPost: { posted_by: postedBy } }),
    ...(status && { status }),
    ...(postId && { post_id: postId }),
  };

  const [items, total] = await prisma.$transaction([
    prisma.jobApplication.findMany({
      where,
      include: applicationInclude,
      orderBy: listOrder,
      ...toPage({ page, limit }),
    }),
    prisma.jobApplication.count({ where }),
  ]);

  return { items, total };
};

export const listForPost = (post_id, db = prisma) =>
  db.jobApplication.findMany({
    where: { post_id },
    include: applicationInclude,
    orderBy: { app_id: 'asc' },
  });

export const listPostIdsForProvider = (provider_id, db = prisma) =>
  db.jobApplication.findMany({ where: { provider_id }, select: { post_id: true } });

export const listProviderIdsForPost = (post_id, db = prisma) =>
  db.jobApplication.findMany({ where: { post_id }, select: { provider_id: true } });

export const countAcceptedForPost = (post_id, db = prisma) =>
  db.jobApplication.count({ where: { post_id, status: ApplicationStatus.ACCEPTED } });

export const listPendingForPost = (post_id, db = prisma) =>
  db.jobApplication.findMany({
    where: { post_id, status: ApplicationStatus.PENDING },
    select: { app_id: true, provider_id: true },
  });

export const existsBetween = (clientId, providerId, db = prisma) =>
  db.jobApplication
    .count({
      where: {
        provider_id: providerId,
        jobPost: { posted_by: clientId },
      },
    })
    .then((n) => n > 0);

// Create / Update
// Application + its milestones in one nested call (same style as createProvider)
export const create = (
  { post_id, provider_id, bid, message, start_date, duration, milestones },
  db = prisma
) =>
  db.jobApplication.create({
    data: {
      post_id,
      provider_id,
      bid,
      message,
      start_date,
      duration,
      milestones: { create: milestones },
    },
    include: applicationInclude,
  });

const applyUpdate = async (tx, app_id, { data, milestones }) => {
  if (data && Object.keys(data).length > 0) {
    await tx.jobApplication.update({ where: { app_id }, data });
  }

  if (milestones !== undefined) {
    await tx.milestone.deleteMany({ where: { app_id } });
    await tx.milestone.createMany({
      data: milestones.map((m) => ({ ...m, app_id })),
    });
  }

  return findWithPost(app_id, tx);
};

// Replacing milestones is a multi-step write, so it runs in its own transaction unless the caller passes one
export const updateWithMilestones = (app_id, payload, db = prisma) => {
  if (db === prisma) {
    return prisma.$transaction((tx) => applyUpdate(tx, app_id, payload));
  }
  return applyUpdate(db, app_id, payload);
};

// Status guard: returns how many rows changed (0 = someone else changed the status first)
export const updateStatusGuarded = async (app_id, from, to, db = prisma) => {
  const { count } = await db.jobApplication.updateMany({
    where: { app_id, status: from },
    data: { status: to },
  });
  return count;
};

// Post cancel / ban side effect (Phase 2)
export const rejectPendingForPost = (post_id, db = prisma) =>
  db.jobApplication.updateMany({
    where: { post_id, status: ApplicationStatus.PENDING },
    data: { status: ApplicationStatus.REJECTED },
  });
