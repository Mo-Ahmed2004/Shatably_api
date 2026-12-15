import prisma from '../config/DBconnection.js';

export const publicUserSelect = {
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

//Find user
export const findUserByEmail = (email) => {
  return prisma.user.findUnique({
    where: { email },
    include: { admin: true, client: true, provider: true },
  });
};

export const findUserById = (u_id) => {
  return prisma.user.findUnique({
    where: { u_id },
    select: { u_id: true, password: true, status: true },
  });
};

// Fetches a user's sanitized public profile and role relations (admin, client, or provider details) for GET /me.
export const findUserProfileById = (u_id) => {
  return prisma.user.findUnique({
    where: { u_id },
    select: {
      ...publicUserSelect,
      created_at: true,
      admin: { select: { role: true } },
      client: { select: { u_id: true } },
      provider: {
        select: {
          description: true,
          doc_status: true,
          avg_rating: true,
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

// excludeUserId: ignore this user's own row (profile edits need "taken by someone ELSE")
export const findUserByEmailOrPhone = (email, phone_num, excludeUserId = null) => {
  const or = [];
  if (email) or.push({ email });
  if (phone_num) or.push({ phone_num });
  if (or.length === 0) return Promise.resolve(null);

  return prisma.user.findFirst({
    where: {
      OR: or,
      ...(excludeUserId && { NOT: { u_id: excludeUserId } }),
    },
    select: { email: true, phone_num: true },
  });
};

//Creat user
export const createClient = (userData) => {
  return prisma.user.create({
    data: {
      ...userData,
      client: { create: {} },
    },
    select: publicUserSelect,
  });
};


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


//Sessions & tokens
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

export const revokeAllUserTokens = (user_id, client = prisma) => {
  return client.refreshToken.updateMany({
    where: { user_id, revoked_at: null },
    data: { revoked_at: new Date() },
  });
};

export const changePasswordAndRevokeSessions = ({
  user_id,
  currentPasswordHash,
  passwordHash,
}) => {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: { u_id: user_id, password: currentPasswordHash },
      data: { password: passwordHash },
    });

    if (updated.count === 0) return false;

    await revokeAllUserTokens(user_id, tx);
    return true;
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

    await revokeAllUserTokens(user_id, tx);

    return true;
  });
};
