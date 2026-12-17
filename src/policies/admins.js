import { UserStatus } from '@prisma/client';
import { ADMIN_ROLES } from '../utils/constants.js';
import { AppError } from '../utils/customError.js';

// Guards
// The routes already require an active super admin, so only the target is checked here.
export const assertCanChangeAdminRole = (target, role, { activeSuperAdmins }) => {
  if (target.role === role) {
    throw new AppError(`Admin already has role ${role}`, 409);
  }

  const isActiveSuperAdmin =
    target.role === ADMIN_ROLES.SUPER_ADMIN && target.user.status === UserStatus.ACTIVE;
  if (isActiveSuperAdmin && activeSuperAdmins <= 1) {
    throw new AppError('Cannot demote the last active super admin', 409);
  }
};

export const assertCanDeleteAdmin = (viewer, target, { activeSuperAdmins }) => {
  if (viewer.u_id === target.u_id) {
    throw new AppError('You cannot delete your own admin account', 403);
  }

  const isActiveSuperAdmin =
    target.role === ADMIN_ROLES.SUPER_ADMIN && target.user.status === UserStatus.ACTIVE;
  if (isActiveSuperAdmin && activeSuperAdmins <= 1) {
    throw new AppError('Cannot delete the last active super admin', 409);
  }
};
