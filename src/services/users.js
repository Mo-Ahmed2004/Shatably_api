import { NotificationType, UserStatus } from '@prisma/client';
import * as userRepo from '../repositories/users.js';
import * as authRepo from '../repositories/auth.js';
import { runInTransaction } from '../repositories/transaction.js';
import * as authService from './auth.js';
import { assertUserIsNew, resolveUserRole } from './accounts.js';
import { notify } from './notifications.js';
import { recomputeProviderRating } from './reviews.js';
import {
  assertCanChangeUserStatus,
  assertCanDeleteAccount,
  userScopeFor,
} from '../policies/users.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS, ADMIN_ROLES, ROLES, STORAGE } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { pageMeta } from '../utils/pagination.js';
import { verifyPassword } from '../utils/password.js';
import { deleteFiles } from '../utils/storage.js';
import logger from '../utils/logger.js';

const userLogger = logger.child({ layer: 'service', module: 'users' });

// Formatting
const formatUser = (user) => {
  const { admin, client, provider, ...userFields } = user;
  const role = resolveUserRole(user);

  return {
    ...userFields,
    role,
    ...(role === ROLES.ADMIN && admin ? { admin_role: admin.role } : {}),
    ...(role === ROLES.PROVIDER && provider ? { provider } : {}),
  };
};

// Queries
export const listUsers = async (viewer, query) => {
  const { items, total } = await userRepo.list({ ...query, ...userScopeFor(viewer) });
  return {
    items: items.map(formatUser),
    meta: pageMeta(query, total),
  };
};

export const getUser = async (viewer, userId) => {
  const user = await userRepo.findById(userId);
  if (!user) throw new NotFoundError('User');
  return formatUser(user);
};

// Mutations
export const updateMe = async (viewer, body) => {
  if (body.email !== undefined || body.phone_num !== undefined) {
    await assertUserIsNew(body, { excludeUserId: viewer.u_id });
  }

  await userRepo.updateProfile(viewer.u_id, body);
  userLogger.info({ userId: viewer.u_id, fields: Object.keys(body) }, 'User profile updated');

  return authService.getMe(viewer.u_id);
};

// Account deletion
// Turns the raw footprint into what the delete needs: ids to remove, providers whose rating
// loses reviews (never the deleted user), and the stored files to clean up after commit.
const planAccountDeletion = (userId, { contracts, paymentProofs, postPhotos, providerDocs }) => {
  const portfolioLinks = contracts.map((c) => c.contractPortfolio).filter(Boolean);
  const ratedProviderIds = new Set(
    contracts
      .filter((c) => c.review && c.application.provider_id !== userId)
      .map((c) => c.application.provider_id)
  );

  return {
    contractIds: contracts.map((c) => c.c_id),
    portfolioIds: portfolioLinks.map((link) => link.pid),
    ratedProviderIds: [...ratedProviderIds],
    publicKeys: [
      ...postPhotos.map((p) => p.photo_url),
      ...portfolioLinks.flatMap((link) => link.portfolioItem.images.map((img) => img.image_url)),
    ],
    privateKeys: [
      ...providerDocs.map((d) => d.file_url),
      ...paymentProofs.map((p) => p.verification_img),
    ],
  };
};

// Hard delete: the user and everything they own is removed from the database (and storage).
export const deleteMe = async (viewer, { password }) => {
  const user = await authRepo.findUserById(viewer.u_id);
  if (!user) {
    userLogger.warn({ userId: viewer.u_id }, 'Account deletion failed: user not found');
    throw new AppError('User account not found', 404);
  }

  if (user.status !== UserStatus.ACTIVE) {
    userLogger.warn(
      { userId: viewer.u_id, status: user.status },
      'Account deletion blocked for inactive account'
    );
    throw new AppError('Account is not active', 403);
  }

  const passwordMatches = await verifyPassword(user.password, password);
  if (!passwordMatches) {
    userLogger.warn({ userId: viewer.u_id, reason: 'invalid_password' }, 'Account deletion failed');
    throw new AppError('Password is incorrect', 401);
  }

  // Guards run inside the transaction so a contract accepted meanwhile cannot slip through
  const plan = await runInTransaction(async (tx) => {
    const activeContracts = await userRepo.countActiveContracts(viewer.u_id, tx);
    const duePayments = await userRepo.countDuePayments(viewer.u_id, tx);
    try {
      assertCanDeleteAccount({ activeContracts, duePayments });
    } catch (err) {
      userLogger.warn(
        { userId: viewer.u_id, activeContracts, duePayments },
        'Account deletion blocked: unsettled contracts or payments'
      );
      throw err;
    }

    const footprint = await userRepo.findAccountFootprint(viewer.u_id, tx);
    const deletion = planAccountDeletion(viewer.u_id, footprint);
    await userRepo.deleteAccount(viewer.u_id, deletion, tx);

    // Reviews of other providers went away with this client's contracts
    for (const providerId of deletion.ratedProviderIds) {
      await recomputeProviderRating(providerId, tx);
    }
    return deletion;
  });

  // Storage cleanup only after the DB commit; failures are logged inside deleteFiles, never thrown
  await Promise.all([
    deleteFiles(plan.publicKeys, STORAGE.VISIBILITY.PUBLIC),
    deleteFiles(plan.privateKeys, STORAGE.VISIBILITY.PRIVATE),
  ]);

  userLogger.info(
    {
      userId: viewer.u_id,
      role: viewer.role,
      contracts: plan.contractIds.length,
      files: plan.publicKeys.length + plan.privateKeys.length,
    },
    'User account deleted'
  );
};

// Status transitions
export const changeStatus = async (viewer, userId, { status }) => {
  const target = await userRepo.findById(userId);
  if (!target) throw new NotFoundError('User');

  assertCanChangeUserStatus(viewer, target);
  assertTransition('user', target.status, status, ACTORS.ADMIN);

  if (target.admin?.role === ADMIN_ROLES.SUPER_ADMIN && status !== UserStatus.ACTIVE) {
    const activeSuperAdmins = await userRepo.countActiveSuperAdmins();
    if (activeSuperAdmins <= 1) {
      userLogger.warn(
        { adminId: viewer.u_id, userId },
        'Status change blocked: cannot deactivate the last active super admin'
      );
      throw new AppError('Cannot deactivate the last active super admin', 409);
    }
  }

  const updated = await runInTransaction(async (tx) => {
    const user = await userRepo.updateStatus(userId, status, tx);
    if (status !== UserStatus.ACTIVE) {
      await authRepo.revokeAllUserTokens(userId, tx);
    }
    await notify(
      {
        recipientId: userId,
        type: NotificationType.ACCOUNT_STATUS,
        message: `Your account is now ${status}`,
        link: '/settings',
      },
      tx
    );
    return user;
  });

  userLogger.info(
    { adminId: viewer.u_id, userId, from: target.status, to: status },
    'User status changed'
  );
  return formatUser(updated);
};
