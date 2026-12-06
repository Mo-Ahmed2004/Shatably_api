import prisma from '../config/DBconnection.js';

export const findUserByEmail = (email) => {
  return prisma.user.findUnique({
    where: { email },
    include: { admin: true, client: true, provider: true },
  });
};


export const findUserByEmailOrPhone = (email, phone_num) => {
  return prisma.user.findFirst({
    where: { OR: [{ email }, { phone_num }] },
    select: { email: true, phone_num: true },
  });
};


const publicUserSelect = {
  u_id: true,
  fname: true,
  lname: true,
  email: true,
  phone_num: true,
  city: true,
  area: true,
  street: true,
  status: true,
  preferred_lang: true,
};

// Nested writes run in a single transaction: users + clients rows
export const createClient = (userData) => {
  return prisma.user.create({
    data: {
      ...userData,
      client: { create: {} }, //tells Prisma to insert a client also following a user
    },
    select: publicUserSelect,
  });
};

// Nested writes run in a single transaction:
// users + providers + provider_trades + (workers | contracting_companies)
export const createProvider = ({ userData, providerData, trades, subtype, subtypeData }) => {
  const subtypeRelation = subtype === 'worker' ? 'worker' : 'contractingCompany';

  return prisma.user.create({
    data: {
      ...userData,
      provider: {
        create: {
          ...providerData,
          trades: { create: trades.map((trade) => ({ trade })) },
          [subtypeRelation]: { create: subtypeData },
        },
      },
    },
    select: {
      ...publicUserSelect,
      provider: {
        select: {
          description: true,
          doc_status: true,
          trades: { select: { trade: true } },
          worker: {
            select: { hourly_rate: true, availability: true, experience: true },
          },
          contractingCompany: {
            select: { name: true, rep_title: true, found_at: true },
          },
        },
      },
    },
  });
};

export const createRefreshToken = (data) => {
  return prisma.refreshToken.create({ data });
};

export const findRefreshTokenByHash = (token_hash) => {
  return prisma.refreshToken.findUnique({
    where: { token_hash },
    include: {
      user: {
        include: { admin: true, client: true, provider: true },
      },
    },
  });
};

export const rotateRefreshToken = ({
  oldTokenId,
  user_id,
  newTokenHash,
  expires_at,
  ip_address = null,
}) => {
  return prisma.$transaction(async (tx) => {
    const revoked = await tx.refreshToken.updateMany({
      where: { id: oldTokenId, revoked_at: null },
      data: { revoked_at: new Date() },
    });

    if (revoked.count === 0) {
      return false;
    }

    await tx.refreshToken.create({
      data: {
        user_id,
        token_hash: newTokenHash,
        expires_at,
        ip_address,
      },
    });

    return true;
  });
};

export const revokeRefreshToken = (id) => {
  return prisma.refreshToken.update({
    where: { id },
    data: { revoked_at: new Date() },
  });
};

export const revokeAllUserTokens = (user_id) => {
  return prisma.refreshToken.updateMany({
    where: { user_id, revoked_at: null },
    data: { revoked_at: new Date() },
  });
};


//Password Reset
export const savePasswordResetToken = (user_id, token_hash, expires_at) => {
  return prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.deleteMany({
      where: { user_id, used_at: null },
    });

    return tx.passwordResetToken.create({
      data: { user_id, token_hash, expires_at },
    });
  });
};
export const findPasswordResetTokenByHash = (token_hash) => {
  return prisma.passwordResetToken.findUnique({
    where: { token_hash },
    include: { user: true },
  });
};
export const completePasswordReset = ({ resetTokenId, user_id, passwordHash }) => {
  return prisma.$transaction(async (tx) => {
    const marked = await tx.passwordResetToken.updateMany({
      where: { id: resetTokenId, used_at: null },
      data: { used_at: new Date() },
    });

    if (marked.count === 0) {
      return false;
    }

    await tx.user.update({
      where: { u_id: user_id },
      data: { password: passwordHash },
    });

    // Log out all existing sessions once password changes
    await tx.refreshToken.updateMany({
      where: { user_id, revoked_at: null },
      data: { revoked_at: new Date() },
    });

    return true;
  });
};
