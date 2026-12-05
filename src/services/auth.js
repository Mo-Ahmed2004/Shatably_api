import crypto from 'node:crypto';
import * as authRepo from '../repositories/auth.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import {
  signAccessToken,
  generateRefreshToken,
  hashToken,
} from '../utils/token.js';
import { AppError } from '../utils/customError.js';
import { sendPasswordResetEmail } from '../utils/email.js';

const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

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

// ==========================================
// Sign up
// ==========================================
const USER_FIELDS = [
  'fname',
  'lname',
  'email',
  'phone_num',
  'city',
  'area',
  'street',
  'preferred_lang',
];

const pick = (obj, keys) =>
  Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

// Friendly 409 before the insert. The DB unique constraints still guard
// against races (P2002 -> 409 in the global error handler).
const assertUserIsNew = async ({ email, phone_num }) => {
  const existing = await authRepo.findUserByEmailOrPhone(email, phone_num);
  if (!existing) return;

  if (existing.email === email) {
    throw new AppError('An account with this email already exists', 409);
  }
  throw new AppError('An account with this phone number already exists', 409);
};

const buildUserData = async (body) => ({
  ...pick(body, USER_FIELDS),
  password: await hashPassword(body.password),
});

export const signupClient = async (body, ip) => {
  await assertUserIsNew(body);

  const user = await authRepo.createClient(await buildUserData(body));
  const session = await issueSession(user, ip);

  return { user: { ...user, role: 'client' }, ...session };
};

export const signupProvider = async (body, ip) => {
  await assertUserIsNew(body);

  const subtypeFields =
    body.provider_type === 'worker'
      ? ['hourly_rate', 'availability', 'experience']
      : ['name', 'rep_title', 'found_at'];

  const user = await authRepo.createProvider({
    userData: await buildUserData(body),
    providerData: { description: body.description },
    trades: body.trades,
    subtype: body.provider_type,
    subtypeData: pick(body, subtypeFields),
  });
  const session = await issueSession(user, ip);

  const { provider, ...userFields } = user;
  const { trades, worker, contractingCompany, ...providerFields } = provider;

  return {
    user: {
      ...userFields,
      role: 'provider',
      provider: {
        ...providerFields,
        provider_type: body.provider_type,
        trades: trades.map((t) => t.trade),
        ...(worker ?? contractingCompany),
      },
    },
    ...session,
  };
};

// ==========================================
// Login & sessions
// ==========================================
export const login = async ({ email, password }, ip) => {
  const user = await authRepo.findUserByEmail(email);
  if (!user) throw new AppError('Invalid email or password', 401);

  const valid = await verifyPassword(user.password, password);
  if (!valid) throw new AppError('Invalid email or password', 401);

  if (user.status !== 'ACTIVE') {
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



export const requestPasswordReset = async (email) => {
  if (!email) return;

  const user = await authRepo.findUserByEmail(email);
  if (!user || user.status !== 'ACTIVE') return;

  const rawToken = crypto.randomBytes(32).toString('hex');
  const hashedToken = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

  await authRepo.savePasswordResetToken(user.u_id, hashedToken, expiresAt);

  const clientUrl = (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/$/, '');
  const resetUrl = `${clientUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

  await sendPasswordResetEmail({
    to: user.email,
    name: user.fname,
    resetUrl,
  });
};

export const resetPassword = async ({ token, password }) => {
  const tokenHash = hashToken(token);
  const stored = await authRepo.findPasswordResetTokenByHash(tokenHash);

  if (!stored || stored.used_at || stored.expires_at < new Date()) {
    throw new AppError('Invalid or expired password reset token', 400);
  }

  const passwordHash = await hashPassword(password);
  const updated = await authRepo.completePasswordReset({
    resetTokenId: stored.id,
    user_id: stored.user_id,
    passwordHash,
  });

  if (!updated) {
    throw new AppError('Invalid or expired password reset token', 400);
  }
};
