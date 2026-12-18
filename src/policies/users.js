import { ROLES, ADMIN_ROLES } from '../utils/constants.js';
import { AppError } from '../utils/customError.js';

// Relationship
export const relationToUser = (viewer, target) => {
  if (viewer?.u_id && viewer.u_id === target?.u_id) return 'self';
  if (viewer?.role === ROLES.ADMIN) return 'admin';
  return 'none';
};

// Guards
export const assertCanChangeUserStatus = (viewer, target) => {
  if (viewer.u_id === target.u_id) {
    throw new AppError('You cannot change your own account status', 403);
  }

  const targetIsAdmin = Boolean(target.admin) || target.role === ROLES.ADMIN;
  if (targetIsAdmin && viewer.adminRole !== ADMIN_ROLES.SUPER_ADMIN) {
    throw new AppError('Only super admins can change an admin account status', 403);
  }
};

// A client/provider may only delete their account once all work and money are settled,
// because the hard delete also removes the contracts and payments shared with the other party.
export const assertCanDeleteAccount = ({ activeContracts, duePayments }) => {
  if (activeContracts > 0) {
    throw new AppError(
      'You cannot delete your account while you have active contracts. Complete or terminate them first',
      409
    );
  }

  if (duePayments > 0) {
    throw new AppError(
      'You cannot delete your account while payments on your contracts are still due',
      409
    );
  }
};

// List scope
export const userScopeFor = (viewer) => ({ excludeUserId: viewer.u_id });
