import { UserStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';

// Projections
const adminAccountSelect = {
  u_id: true,
  role: true,
  user: {
    select: {
      fname: true,
      lname: true,
      email: true,
      phone_num: true,
      status: true,
      created_at: true,
    },
  },
};

// Find / List
// Returns { u_id, role } only when the admin row exists AND the user account is ACTIVE; otherwise null.
export const findActiveAdminById = (u_id, db = prisma) =>
  db.admin.findFirst({
    where: { u_id, user: { status: UserStatus.ACTIVE } },
    select: { u_id: true, role: true },
  });

export const findById = (u_id, db = prisma) =>
  db.admin.findUnique({ where: { u_id }, select: adminAccountSelect });

export const list = (db = prisma) =>
  db.admin.findMany({
    select: adminAccountSelect,
    orderBy: [{ user: { created_at: 'desc' } }, { u_id: 'asc' }],
  });

// Create / Update
export const createAdminUser = ({ userData, role }, db = prisma) =>
  db.admin.create({
    data: { role, user: { create: userData } },
    select: adminAccountSelect,
  });

export const updateRole = (u_id, role, db = prisma) =>
  db.admin.update({ where: { u_id }, data: { role }, select: adminAccountSelect });

// Delete
// Deleting the User cascades to Admin, RefreshToken, PasswordResetToken, and Notification,
// while keeping verified providers and approved payments intact (onDelete: SetNull).
export const deleteAdminUser = (u_id, db = prisma) => db.user.delete({ where: { u_id } });
