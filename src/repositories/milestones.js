import { MilestoneStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';

// Find / List
export const findById = (m_id, db = prisma) =>
  db.milestone.findUnique({ where: { m_id }, include: { payment: true } });

export const countNotCompleted = (app_id, db = prisma) =>
  db.milestone.count({
    where: {
      app_id,
      status: { not: MilestoneStatus.COMPLETED },
    },
  });

// Update
// Status guard: count 0 means someone else changed the status first
export const updateStatusGuarded = (m_id, from, to, db = prisma) =>
  db.milestone.updateMany({ where: { m_id, status: from }, data: { status: to } });
