import * as authRepo from '../repositories/authRepository.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import {
  signAccessToken,
  generateRefreshToken,
  hashToken,
} from '../utils/tokens.js';
import { AppError } from '../utils/customError.js';

const issueSession = async (user, ip = null) => {
  const accessToken = signAccessToken({ sub: user.u_id });
  const { rawToken, tokenHash, expiresAt } = generateRefreshToken();

  await authRepo.createRefreshToken({
    user_id: user.u_id,
    token_hash: tokenHash,
    expires_at: expiresAt,
    ip_address: ip,
  });

  return { accessToken, rawToken, expiresAt };
};

export const login = async ({ email, password }, ip) => {
  const user = await authRepo.findUserByEmail(email);
  if (!user) throw new AppError('Invalid email or password', 401);

  const valid = await verifyPassword(user.password, password);
  if (!valid) throw new AppError('Invalid email or password', 401);

  if (user.account_status !== 'ACTIVE') {
    throw new AppError('Account is not active', 403);
  }

  return issueSession(user, ip);
};

export const refreshSession = async (rawToken, ip) => {
  if (!rawToken) throw new AppError('Refresh token missing', 401);

  const tokenHash = hashToken(rawToken);
  const stored = await authRepo.findRefreshTokenByHash(tokenHash);

  //Case 1 token not exist
  if (!stored) throw new AppError('Invalid refresh token', 401);

  //Case 2 Reuse detection: someone replayed an already-rotated token!
  if (stored.revoked_at) {
    await authRepo.revokeAllUserTokens(stored.user_id);
    throw new AppError('Refresh token reuse detected — please log in again', 401);
  }

  //Case 3 refresh token expired
  if (stored.expires_at < new Date()) {
    throw new AppError('Refresh token expired', 401);
  }

  // Rotate: issue a new token pair and mark the old one revoked
  const nextSession = await issueSession(stored.user, ip);
  await authRepo.revokeRefreshToken(stored.id);

  return nextSession;
};

export const logout = async (rawToken) => {
  if (!rawToken) return;
  const stored = await authRepo.findRefreshTokenByHash(hashToken(rawToken));
  if (stored && !stored.revoked_at) {
    await authRepo.revokeRefreshToken(stored.id);
  }
};