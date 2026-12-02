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