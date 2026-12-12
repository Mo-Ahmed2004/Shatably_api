import * as authRepo from '../repositories/auth.js';
import { hashPassword } from '../utils/password.js';
import { pick } from '../utils/object.js';
import { ROLES } from '../utils/constants.js';
import { AppError } from '../utils/customError.js';

export const USER_FIELDS = Object.freeze([
  'fname',
  'lname',
  'email',
  'phone_num',
  'city',
  'area',
  'street',
  'preferred_lang',
]);

// Formatting
// Derives the user's primary application role from loaded role relations.
export const resolveUserRole = (user) => {
  if (user.role) return user.role;
  if (user.admin) return ROLES.ADMIN;
  if (user.provider) return ROLES.PROVIDER;
  if (user.client) return ROLES.CLIENT;
  return null;
};

// Flattens Prisma provider relations (trades + worker/contractingCompany subtype) into the public API response shape.
// Any other selected provider column (e.g. avg_rating, doc_status) passes through unchanged.
export const formatProviderProfile = (provider, explicitType = null) => {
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

// Checks
// Throws 409 when the email or phone number belongs to another account.
// Pass { excludeUserId } on profile edits so the user's own row doesn't count as a conflict.
export const assertUserIsNew = async ({ email, phone_num }, { excludeUserId = null } = {}) => {
  const existing = await authRepo.findUserByEmailOrPhone(email, phone_num, excludeUserId);
  if (!existing) return;

  if (existing.email === email) {
    throw new AppError('An account with this email already exists', 409);
  }
  throw new AppError('An account with this phone number already exists', 409);
};

// Builders
// Picks the persisted user columns from a validated body and hashes the password.
export const buildUserData = async (body) => ({
  ...pick(body, USER_FIELDS),
  password: await hashPassword(body.password),
});
