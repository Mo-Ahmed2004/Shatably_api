import { InvitationStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';

// Created in Phase 2 with only what the posts module needs; Phase 3 extends THIS file.

// Find / List
export const findByPostAndProvider = (post_id, provider_id, db = prisma) =>
  db.jobInvitation.findUnique({
    where: { post_id_provider_id: { post_id, provider_id } },
  });

export const listPendingForPost = (post_id, db = prisma) =>
  db.jobInvitation.findMany({
    where: { post_id, status: InvitationStatus.PENDING },
    select: { inv_id: true, provider_id: true },
  });

// Delete (post cancel / ban side effect; the enum has no CANCELLED value)
export const deletePendingForPost = (post_id, db = prisma) =>
  db.jobInvitation.deleteMany({ where: { post_id, status: InvitationStatus.PENDING } });
