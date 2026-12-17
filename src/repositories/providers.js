import { ProviderDocStatus, UserStatus } from '@prisma/client';
import prisma from '../config/DBconnection.js';
import { toPage } from '../utils/pagination.js';
import { publicUserSelect } from './auth.js';

// Projections
const providerProfileSelect = {
  u_id: true,
  description: true,
  doc_status: true,
  avg_rating: true,
  verified_by_admin_id: true,
  verified_at: true,
  user: {
    select: {
      ...publicUserSelect,
      created_at: true,
    },
  },
  trades: { select: { trade: true } },
  worker: { select: { hourly_rate: true, availability: true, experience: true } },
  contractingCompany: { select: { name: true, rep_title: true, found_at: true } },
};

// Small provider card embedded in applications / invitations (never contact details).
// worker / contractingCompany are selected only to derive provider_type (and the company name).
export const providerSummarySelect = {
  u_id: true,
  avg_rating: true,
  user: { select: { fname: true, lname: true, city: true } },
  worker: { select: { provider_id: true } },
  contractingCompany: { select: { name: true } },
};

const buildOrderBy = (sort) => {
  if (sort === 'rating') {
    return [{ avg_rating: { sort: 'desc', nulls: 'last' } }, { user: { created_at: 'desc' } }];
  }
  if (sort === 'hourly_rate') {
    return [{ worker: { hourly_rate: 'asc' } }, { user: { created_at: 'desc' } }];
  }
  return { user: { created_at: 'desc' } };
};

// Find / Search
export const search = async ({
  q,
  trade,
  city,
  type,
  minRating,
  maxHourlyRate,
  doc_status,
  docStatus,
  onlyVisible,
  sort,
  page,
  limit,
}) => {
  const conditions = [];
  const requestedDocStatus = docStatus ?? doc_status;

  if (onlyVisible) {
    conditions.push({ doc_status: ProviderDocStatus.APPROVED });
    conditions.push({ user: { status: UserStatus.ACTIVE } });
  } else if (requestedDocStatus) {
    conditions.push({ doc_status: requestedDocStatus });
  }

  if (trade) {
    conditions.push({ trades: { some: { trade } } });
  }
  if (city) {
    conditions.push({ user: { city: { contains: city, mode: 'insensitive' } } });
  }
  if (type === 'worker') {
    conditions.push({ worker: { isNot: null } });
  } else if (type === 'contracting_company') {
    conditions.push({ contractingCompany: { isNot: null } });
  }
  if (minRating !== undefined) {
    conditions.push({ avg_rating: { gte: minRating } });
  }
  if (maxHourlyRate !== undefined) {
    conditions.push({ worker: { is: { hourly_rate: { lte: maxHourlyRate } } } });
  }
  if (q) {
    conditions.push({
      OR: [
        { user: { fname: { contains: q, mode: 'insensitive' } } },
        { user: { lname: { contains: q, mode: 'insensitive' } } },
        { description: { contains: q, mode: 'insensitive' } },
        { contractingCompany: { is: { name: { contains: q, mode: 'insensitive' } } } },
      ],
    });
  }

  const where = conditions.length > 0 ? { AND: conditions } : {};
  const orderBy = buildOrderBy(sort);

  const [items, total] = await prisma.$transaction([
    prisma.provider.findMany({
      where,
      select: providerProfileSelect,
      orderBy,
      ...toPage({ page, limit }),
    }),
    prisma.provider.count({ where }),
  ]);

  return { items, total };
};

export const findProfileById = (u_id, db = prisma) =>
  db.provider.findUnique({
    where: { u_id },
    select: providerProfileSelect,
  });

export const isVerified = async (u_id, db = prisma) => {
  const count = await db.provider.count({
    where: {
      u_id,
      doc_status: ProviderDocStatus.APPROVED,
      user: { status: UserStatus.ACTIVE },
    },
  });
  return count > 0;
};

// Update profile
const applyProfileUpdate = async (tx, u_id, { providerData, trades, subtype, subtypeData }) => {
  if (providerData && Object.keys(providerData).length > 0) {
    await tx.provider.update({ where: { u_id }, data: providerData });
  }

  if (trades !== undefined) {
    await tx.providerTrade.deleteMany({ where: { provider_id: u_id } });
    await tx.providerTrade.createMany({
      data: trades.map((trade) => ({ provider_id: u_id, trade })),
    });
  }

  if (subtypeData && Object.keys(subtypeData).length > 0) {
    const model = subtype === 'worker' ? 'worker' : 'contractingCompany';
    await tx[model].update({ where: { provider_id: u_id }, data: subtypeData });
  }

  return findProfileById(u_id, tx);
};

export const updateProfile = (u_id, payload, db = prisma) => {
  if (db === prisma) {
    return prisma.$transaction((tx) => applyProfileUpdate(tx, u_id, payload));
  }
  return applyProfileUpdate(db, u_id, payload);
};

// Stored procedure (migration simple_stored_procedures). Only services/reviews.js (recomputeProviderRating) may call this.
export const updateAvgRating = async (u_id, avg_rating, db = prisma) => {
  await db.$executeRaw`CALL update_provider_avg_rating(${u_id}::uuid, ${avg_rating}::numeric)`;
  return { u_id };
};

// Verification documents
export const listDocs = (provider_id, db = prisma) =>
  db.providerVerificationDoc.findMany({
    where: { provider_id },
    orderBy: { uploaded_at: 'desc' },
  });

export const findDoc = (id, db = prisma) =>
  db.providerVerificationDoc.findUnique({
    where: { id },
  });

export const createDocs = async (provider_id, fileUrls, db = prisma) => {
  await db.providerVerificationDoc.createMany({
    data: fileUrls.map((file_url) => ({ provider_id, file_url })),
  });
  return listDocs(provider_id, db);
};

export const deleteDoc = (id, db = prisma) =>
  db.providerVerificationDoc.delete({
    where: { id },
  });

// Stored procedure (migration simple_stored_procedures). Guarded by `from` status so concurrent updates return 0.
export const updateDocStatus = async (
  u_id,
  { from, doc_status, verified_by_admin_id = null, verified_at = null },
  db = prisma
) => {
  const [result] = await db.$queryRaw`
    CALL review_provider_docs(
      ${u_id}::uuid,
      ${from}::text,
      ${doc_status}::text,
      ${verified_by_admin_id}::uuid,
      ${verified_at}::timestamp
    )
  `;
  return result.updated_count;
};
