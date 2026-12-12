import { ApplicationStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';

// Created in Phase 2 with only what the posts module needs; Phase 3 extends THIS file.

// Find / List
export const findByPostAndProvider = (post_id, provider_id, db = prisma) =>
  db.jobApplication.findUnique({
    where: { post_id_provider_id: { post_id, provider_id } },
  });

export const listPostIdsForProvider = (provider_id, db = prisma) =>
  db.jobApplication.findMany({ where: { provider_id }, select: { post_id: true } });

export const countAcceptedForPost = (post_id, db = prisma) =>
  db.jobApplication.count({ where: { post_id, status: ApplicationStatus.ACCEPTED } });

export const listPendingForPost = (post_id, db = prisma) =>
  db.jobApplication.findMany({
    where: { post_id, status: ApplicationStatus.PENDING },
    select: { app_id: true, provider_id: true },
  });

// Update (post cancel / ban side effect)
export const rejectPendingForPost = (post_id, db = prisma) =>
  db.jobApplication.updateMany({
    where: { post_id, status: ApplicationStatus.PENDING },
    data: { status: ApplicationStatus.REJECTED },
  });
