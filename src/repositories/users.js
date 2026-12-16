import { AdminRole, UserStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { ROLES } from '../utils/constants.js';
import { createdBetween } from '../utils/dateRange.js';
import { toPage } from '../utils/pagination.js';
import { publicUserSelect } from './auth.js';

// Projections
const userWithRolesSelect = {
  ...publicUserSelect,
  created_at: true,
  admin: { select: { role: true } },
  client: { select: { u_id: true } },
  provider: { select: { doc_status: true, avg_rating: true } },
};

const roleFilter = (role) => {
  if (role === ROLES.ADMIN) return { admin: { isNot: null } };
  if (role === ROLES.CLIENT) return { client: { isNot: null } };
  if (role === ROLES.PROVIDER) return { provider: { isNot: null } };
  return {};
};

// Find / List
export const findById = (u_id, db = prisma) =>
  db.user.findUnique({
    where: { u_id },
    select: userWithRolesSelect,
  });

export const list = async ({
  excludeUserId,
  role,
  status,
  q,
  createdFrom,
  createdTo,
  page,
  limit,
}) => {
  const where = {
    ...(excludeUserId ? { u_id: { not: excludeUserId } } : {}),
    ...(role ? roleFilter(role) : {}),
    ...(status ? { status } : {}),
    ...createdBetween(createdFrom, createdTo),
    ...(q
      ? {
          OR: [
            { fname: { contains: q, mode: 'insensitive' } },
            { lname: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
            { phone_num: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const [items, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      select: userWithRolesSelect,
      orderBy: { created_at: 'desc' },
      ...toPage({ page, limit }),
    }),
    prisma.user.count({ where }),
  ]);

  return { items, total };
};

export const countActiveSuperAdmins = (db = prisma) =>
  db.admin.count({
    where: { role: AdminRole.SUPER_ADMIN, user: { status: UserStatus.ACTIVE } },
  });

// Update
export const updateProfile = (u_id, data, db = prisma) =>
  db.user.update({
    where: { u_id },
    data,
    select: userWithRolesSelect,
  });

export const updateStatus = (u_id, status, db = prisma) =>
  db.user.update({
    where: { u_id },
    data: { status },
    select: userWithRolesSelect,
  });
