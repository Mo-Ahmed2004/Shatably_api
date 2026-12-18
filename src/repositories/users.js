import { AdminRole, ContractStatus, PaymentStatus, UserStatus } from '@prisma/client';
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

// Account deletion (self-service, client or provider)
// A user is either a client or a provider, so "their" applications match either side of the hire.
const accountApplications = (u_id) => ({
  OR: [{ provider_id: u_id }, { jobPost: { posted_by: u_id } }],
});

export const countActiveContracts = (u_id, db = prisma) =>
  db.contract.count({
    where: { status: ContractStatus.ACTIVE, application: accountApplications(u_id) },
  });

// Due = any payment that is not COMPLETED yet (UNPAID, PENDING_VERIFICATION, REJECTED)
export const countDuePayments = (u_id, db = prisma) =>
  db.payment.count({
    where: {
      status: { not: PaymentStatus.COMPLETED },
      milestone: { application: accountApplications(u_id) },
    },
  });

// Everything the hard delete must remove explicitly (Restrict FKs) plus the stored file keys to clean up
export const findAccountFootprint = async (u_id, db = prisma) => {
  const contracts = await db.contract.findMany({
    where: { application: accountApplications(u_id) },
    select: {
      c_id: true,
      application: { select: { provider_id: true } },
      review: { select: { r_id: true } },
      contractPortfolio: {
        select: {
          pid: true,
          portfolioItem: { select: { images: { select: { image_url: true } } } },
        },
      },
    },
  });

  const paymentProofs = await db.payment.findMany({
    where: {
      verification_img: { not: null },
      milestone: { application: accountApplications(u_id) },
    },
    select: { verification_img: true },
  });

  const postPhotos = await db.jobPostPhoto.findMany({
    where: { jobPost: { posted_by: u_id } },
    select: { photo_url: true },
  });

  const providerDocs = await db.providerVerificationDoc.findMany({
    where: { provider_id: u_id },
    select: { file_url: true },
  });

  return { contracts, paymentProofs, postPhotos, providerDocs };
};

// Order matters: Payment -> Milestone and Contract -> JobApplication are onDelete: Restrict,
// and portfolio items are only linked through contract_portfolio, so they are removed first.
// Deleting the User then cascades to Client/Provider, posts, applications, milestones, invitations,
// docs, trades, notifications and tokens; chats/messages are SetNull, so the other side keeps a closed chat.
export const deleteAccount = async (u_id, { contractIds, portfolioIds }, db = prisma) => {
  await db.payment.deleteMany({ where: { milestone: { application: accountApplications(u_id) } } });
  if (portfolioIds.length > 0) {
    await db.portfolioItem.deleteMany({ where: { pid: { in: portfolioIds } } });
  }
  if (contractIds.length > 0) {
    await db.contract.deleteMany({ where: { c_id: { in: contractIds } } });
  }
  // Chats whose other participant is already gone would be left with nobody in them
  await db.chat.deleteMany({
    where: {
      OR: [
        { client_id: u_id, provider_id: null },
        { provider_id: u_id, client_id: null },
      ],
    },
  });
  await db.user.delete({ where: { u_id } });
};
