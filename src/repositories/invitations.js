import { InvitationStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { toPage } from '../utils/pagination.js';
import { providerSummarySelect } from './providers.js';

// Created in Phase 2 (posts side effects), extended in Phase 3 (hiring).

// Projections
const invitationInclude = {
  jobPost: {
    select: {
      post_id: true,
      title: true,
      status: true,
      posted_by: true,
      client: { select: { user: { select: { u_id: true, fname: true, lname: true } } } },
    },
  },
  provider: { select: providerSummarySelect },
};

// Invitations have no created_at column: newest posts first, then a stable tie-break for paging
const listOrder = [{ jobPost: { created_at: 'desc' } }, { inv_id: 'asc' }];

// Find / List
export const findByPostAndProvider = (post_id, provider_id, db = prisma) =>
  db.jobInvitation.findUnique({
    where: { post_id_provider_id: { post_id, provider_id } },
    include: invitationInclude,
  });

export const findById = (inv_id, db = prisma) =>
  db.jobInvitation.findUnique({ where: { inv_id }, include: invitationInclude });

export const list = async ({ providerId, postedBy, status, postId, page, limit }) => {
  const where = {
    ...(providerId && { provider_id: providerId }),
    ...(postedBy && { jobPost: { posted_by: postedBy } }),
    ...(status && { status }),
    ...(postId && { post_id: postId }),
  };

  const [items, total] = await prisma.$transaction([
    prisma.jobInvitation.findMany({
      where,
      include: invitationInclude,
      orderBy: listOrder,
      ...toPage({ page, limit }),
    }),
    prisma.jobInvitation.count({ where }),
  ]);

  return { items, total };
};

export const listForPost = (post_id, db = prisma) =>
  db.jobInvitation.findMany({
    where: { post_id },
    include: invitationInclude,
    orderBy: { inv_id: 'asc' },
  });

export const listPendingForPost = (post_id, db = prisma) =>
  db.jobInvitation.findMany({
    where: { post_id, status: InvitationStatus.PENDING },
    select: { inv_id: true, provider_id: true },
  });

export const listProviderIdsForPost = (post_id, db = prisma) =>
  db.jobInvitation.findMany({ where: { post_id }, select: { provider_id: true } });

export const existsBetween = (clientId, providerId, db = prisma) =>
  db.jobInvitation
    .count({
      where: {
        provider_id: providerId,
        jobPost: { posted_by: clientId },
      },
    })
    .then((n) => n > 0);

// Create / Update
export const create = ({ post_id, provider_id, message }, db = prisma) =>
  db.jobInvitation.create({
    data: { post_id, provider_id, message },
    include: invitationInclude,
  });

// "Accepting an invitation = applying": the apply transaction flips a matching PENDING invitation.
// Returns how many rows changed (0 or 1).
export const markAcceptedIfPending = async (post_id, provider_id, db = prisma) => {
  const { count } = await db.jobInvitation.updateMany({
    where: { post_id, provider_id, status: InvitationStatus.PENDING },
    data: { status: InvitationStatus.ACCEPTED },
  });
  return count;
};

// Status guard: returns how many rows changed (0 = someone else changed the status first)
export const updateStatusGuarded = async (inv_id, from, to, db = prisma) => {
  const { count } = await db.jobInvitation.updateMany({
    where: { inv_id, status: from },
    data: { status: to },
  });
  return count;
};

// Delete
// The client cancels a PENDING invitation (the enum has no CANCELLED value). Returns rows deleted.
export const deleteIfPending = async (inv_id, db = prisma) => {
  const { count } = await db.jobInvitation.deleteMany({
    where: { inv_id, status: InvitationStatus.PENDING },
  });
  return count;
};

// Post cancel / ban side effect (Phase 2)
export const deletePendingForPost = (post_id, db = prisma) =>
  db.jobInvitation.deleteMany({ where: { post_id, status: InvitationStatus.PENDING } });
