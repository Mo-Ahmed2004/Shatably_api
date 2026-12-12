import { UserStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';

// Find
// Returns { u_id, role } only when the admin row exists AND the user account is ACTIVE; otherwise null.
export const findActiveAdminById = (u_id, db = prisma) =>
  db.admin.findFirst({
    where: { u_id, user: { status: UserStatus.ACTIVE } },
    select: { u_id: true, role: true },
  });
