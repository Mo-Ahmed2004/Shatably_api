import { NotificationType, UserStatus } from '@prisma/client';
import * as userRepo from '../repositories/users.js';
import * as authRepo from '../repositories/auth.js';
import { runInTransaction } from '../repositories/transaction.js';
import * as authService from './auth.js';
import { assertUserIsNew, resolveUserRole } from './accounts.js';
import { notify } from './notifications.js';
import { assertCanChangeUserStatus, userScopeFor } from '../policies/users.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS, ADMIN_ROLES, ROLES } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { pageMeta } from '../utils/pagination.js';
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
