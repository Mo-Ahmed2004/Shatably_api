import prisma from '../config/DBconnection.js';

export const findUserByEmail = (email) => {
  return prisma.user.findUnique({
    where: { email },
    include: { admin: true, client: true, provider: true },
  });
};

export const createRefreshToken = (data) => {
  return prisma.refreshToken.create({ data });
};

export const findRefreshTokenByHash = (token_hash) => {
  return prisma.refreshToken.findUnique({
    where: { token_hash },
    include: { user: true },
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
