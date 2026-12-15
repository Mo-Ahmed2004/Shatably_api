import prisma from '../config/DBconnection.js';

// Created minimal in Phase 4 (completing a milestone creates its payment); Phase 5 extends THIS file.

// Find / List
export const findByMilestoneIds = (milestoneIds, db = prisma) =>
  db.payment.findMany({ where: { milestone_id: { in: milestoneIds } } });

// Create
export const create = ({ milestone_id, fee_percent }, db = prisma) =>
  db.payment.create({ data: { milestone_id, fee_percent } });
