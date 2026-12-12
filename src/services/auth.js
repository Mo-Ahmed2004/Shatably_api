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
import logger from '../utils/logger.js';

const authLogger = logger.child({ layer: 'service', module: 'auth' });

const getResetTokenTtlMinutes = () => Number(process.env.RESET_TOKEN_EXPIRES_MINUTES) || 15;

// Derives the user's primary application role from loaded role relations.
const resolveUserRole = (user) => {
  if (user.role) return user.role;
  if (user.admin) return 'admin';
  if (user.provider) return 'provider';
  if (user.client) return 'client';
  return null;
};

// Flattens Prisma provider relations (trades + worker/contractingCompany subtype) into the public API response shape.
const formatProviderProfile = (provider, explicitType = null) => {
  const { trades, worker, contractingCompany, ...providerFields } = provider;
  const providerType =
    explicitType ?? (worker ? 'worker' : contractingCompany ? 'contracting_company' : null);

  return {
    ...providerFields,
    ...(providerType ? { provider_type: providerType } : {}),
    trades: trades.map((t) => t.trade),
    ...(worker ?? contractingCompany),
  };
};


// Sign up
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

//Checks if already exists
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
  const session = await issueSession(user, ip, 'client');

  authLogger.info({ userId: user.u_id, role: 'client' }, 'User signed up');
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
  const session = await issueSession(user, ip, 'provider');

  authLogger.info(
    { userId: user.u_id, role: 'provider', providerType: body.provider_type },
    'User signed up'
  );

  const { provider, ...userFields } = user;

  return {
    user: {
      ...userFields,
      role: 'provider',
      provider: formatProviderProfile(provider, body.provider_type),
    },
    ...session,
  };
};


// Login & sessions
export const login = async ({ email, password }, ip) => {
  const user = await authRepo.findUserByEmail(email);
  if (!user) {
    authLogger.warn({ reason: 'user_not_found' }, 'Login failed');
    throw new AppError('Invalid email or password', 401);
  }

  const valid = await verifyPassword(user.password, password);
  if (!valid) {
    authLogger.warn({ userId: user.u_id, reason: 'invalid_password' }, 'Login failed');
    throw new AppError('Invalid email or password', 401);
  }

  if (user.status !== 'ACTIVE') {
    authLogger.warn({ userId: user.u_id, status: user.status }, 'Login blocked for inactive account');
    throw new AppError('Account is not active', 403);
  }

  const session = await issueSession(user, ip);
  authLogger.info({ userId: user.u_id, role: session.role }, 'User logged in');
  return session;
};

const issueSession = async (user, ip = null, explicitRole = null) => {
  const role = explicitRole ?? resolveUserRole(user);
  if (!role) {
    throw new AppError('User account has no assigned role', 403);
  }

  const accessToken = signAccessToken({ sub: user.u_id, role });
  const { rawToken, tokenHash, expiresAt } = generateRefreshToken();

  await authRepo.createRefreshToken({
    user_id: user.u_id,
    token_hash: tokenHash,
    expires_at: expiresAt,
    ip_address: ip,
  });

  return { accessToken, rawToken, expiresAt, role };
};

export const refreshSession = async (rawToken, ip) => {
  if (!rawToken) throw new AppError('Refresh token missing', 401);

  const tokenHash = hashToken(rawToken);
  const stored = await authRepo.findRefreshTokenByHash(tokenHash);

  // Case 1: token does not exist
  if (!stored) {
    authLogger.warn('Refresh failed: unknown token');
    throw new AppError('Invalid refresh token', 401);
  }

  // Case 2: reuse detection — someone replayed an already-rotated/revoked token
  if (stored.revoked_at) {
    await authRepo.revokeAllUserTokens(stored.user_id);
    authLogger.warn({ userId: stored.user_id, ip }, 'Refresh token reuse detected — revoked all sessions');
    throw new AppError('Refresh token reuse detected — please log in again', 401);
  }

  // Case 3: token expired
  if (stored.expires_at < new Date()) {
    authLogger.warn({ userId: stored.user_id }, 'Refresh failed: token expired');
    throw new AppError('Refresh token expired', 401);
  }

  // Case 4: account suspended/banned since login
  if (stored.user.status !== 'ACTIVE') {
    await authRepo.revokeAllUserTokens(stored.user_id);
    authLogger.warn({ userId: stored.user_id, status: stored.user.status }, 'Refresh blocked for inactive account');
    throw new AppError('Account is not active', 403);
  }

  const role = resolveUserRole(stored.user);
  if (!role) {
    throw new AppError('User account has no assigned role', 403);
  }

  const accessToken = signAccessToken({ sub: stored.user.u_id, role });
  const { rawToken: nextRawToken, tokenHash: nextTokenHash, expiresAt } = generateRefreshToken();

  // Atomically revoke the old token and create the rotated replacement
  const rotated = await authRepo.rotateRefreshToken({
    oldTokenId: stored.id,
    user_id: stored.user_id,
    newTokenHash: nextTokenHash,
    expires_at: expiresAt,
    ip_address: ip,
  });

  if (!rotated) {
    await authRepo.revokeAllUserTokens(stored.user_id);
    authLogger.warn({ userId: stored.user_id, ip }, 'Concurrent refresh token reuse detected');
    throw new AppError('Refresh token reuse detected — please log in again', 401);
  }

  authLogger.debug({ userId: stored.user_id, role }, 'Session refreshed');
  return { accessToken, rawToken: nextRawToken, expiresAt };
};

export const logout = async (rawToken) => {
  if (!rawToken) return;
  const stored = await authRepo.findRefreshTokenByHash(hashToken(rawToken));
  if (stored && !stored.revoked_at) {
    await authRepo.revokeRefreshToken(stored.id);
    authLogger.info({ userId: stored.user_id }, 'User logged out');
  }
};

// Loads the authenticated user's profile, enforces active status & assigned role, and returns the sanitized user payload.
export const getMe = async (userId) => {
  const user = await authRepo.findUserProfileById(userId);
  if (!user) {
    authLogger.warn({ userId }, 'Get current user failed: user not found');
    throw new AppError('User account not found', 404);
  }

  if (user.status !== 'ACTIVE') {
    authLogger.warn({ userId, status: user.status }, 'Get current user blocked for inactive account');
    throw new AppError('Account is not active', 403);
  }

  const role = resolveUserRole(user);
  if (!role) {
    authLogger.warn({ userId }, 'Get current user failed: user has no assigned role');
    throw new AppError('User account has no assigned role', 403);
  }

  const { admin, client, provider, ...userFields } = user;
  const profile = {
    ...userFields,
    role,
    ...(role === 'provider' && provider ? { provider: formatProviderProfile(provider) } : {}),
    ...(role === 'admin' && admin ? { admin_role: admin.role } : {}),
  };

  authLogger.debug({ userId, role }, 'Fetched current user profile');
  return profile;
};


// Password reset
export const requestPasswordReset = async (email) => {
  if (!email) return;

  const user = await authRepo.findUserByEmail(email);
  if (!user || user.status !== 'ACTIVE') {
    authLogger.debug({ found: Boolean(user) }, 'Password reset requested for non-eligible account');
    return;
  }

  const resetTokenTtlMinutes = getResetTokenTtlMinutes();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const hashedToken = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + resetTokenTtlMinutes * 60 * 1000);

  await authRepo.savePasswordResetToken(user.u_id, hashedToken, expiresAt);

  const clientUrl = (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/$/, '');
  const resetUrl = `${clientUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

  await sendPasswordResetEmail({
    to: user.email,
    name: user.fname,
    resetUrl,
    expiresInMinutes: resetTokenTtlMinutes,
  });

  authLogger.info({ userId: user.u_id }, 'Password reset email sent');
};

export const resetPassword = async ({ token, password }) => {
  const tokenHash = hashToken(token);
  const stored = await authRepo.findPasswordResetTokenByHash(tokenHash);

  if (!stored || stored.used_at || stored.expires_at < new Date()) {
    authLogger.warn({ found: Boolean(stored) }, 'Invalid or expired password reset token');
    throw new AppError('Invalid or expired password reset token', 400);
  }

  if (stored.user?.status !== 'ACTIVE') {
    authLogger.warn(
      { userId: stored.user_id, status: stored.user?.status },
      'Password reset blocked for inactive account'
    );
    throw new AppError('Account is not active', 403);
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

  authLogger.info({ userId: stored.user_id }, 'Password reset completed and sessions revoked');
};

export const changePassword = async (userId, { oldPassword, newPassword }) => {
  const user = await authRepo.findUserById(userId);
  if (!user) {
    authLogger.warn({ userId }, 'Password change failed: user not found');
    throw new AppError('User account not found', 404);
  }

  if (user.status !== 'ACTIVE') {
    authLogger.warn({ userId, status: user.status }, 'Password change blocked for inactive account');
    throw new AppError('Account is not active', 403);
  }

  const currentPasswordMatches = await verifyPassword(user.password, oldPassword);
  if (!currentPasswordMatches) {
    authLogger.warn({ userId, reason: 'invalid_current_password' }, 'Password change failed');
    throw new AppError('Current password is incorrect', 401);
  }

  const passwordHash = await hashPassword(newPassword);
  const changed = await authRepo.changePasswordAndRevokeSessions({
    user_id: userId,
    currentPasswordHash: user.password,
    passwordHash,
  });

  if (!changed) {
    authLogger.warn({ userId, reason: 'password_changed_concurrently' }, 'Password change failed');
    throw new AppError('Current password is incorrect', 401);
  }

  authLogger.info({ userId }, 'Password changed and refresh sessions revoked');
};
