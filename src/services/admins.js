import * as adminRepo from '../repositories/admins.js';
import * as userRepo from '../repositories/users.js';
import { assertUserIsNew, buildUserData } from './accounts.js';
import { assertCanChangeAdminRole, assertCanDeleteAdmin } from '../policies/admins.js';
import { NotFoundError } from '../utils/customError.js';
import logger from '../utils/logger.js';

const adminLogger = logger.child({ layer: 'service', module: 'admins' });

// Formatting
const formatAdmin = ({ user, ...admin }) => ({ ...admin, ...user });

// Queries
// Returns { u_id, role } for an existing admin whose account is ACTIVE, otherwise null.
export const getActiveAdmin = async (u_id) => {
  const admin = await adminRepo.findActiveAdminById(u_id);
  if (!admin) adminLogger.debug({ userId: u_id }, 'No active admin found');
  return admin;
};

export const listAdmins = async () => {
  const admins = await adminRepo.list();
  return { items: admins.map(formatAdmin) };
};

// Mutations
export const createAdmin = async (viewer, body) => {
  await assertUserIsNew(body);
  const admin = await adminRepo.createAdminUser({
    userData: await buildUserData(body),
    role: body.role,
  });

  adminLogger.info(
    { createdBy: viewer.u_id, adminId: admin.u_id, role: admin.role },
    'Admin account created'
  );
  return formatAdmin(admin);
};

// Takes effect on the admin's next request: requireAdminRole reads the role from the DB every time
export const changeAdminRole = async (viewer, adminId, { role }) => {
  const target = await adminRepo.findById(adminId);
  if (!target) throw new NotFoundError('Admin');

  const activeSuperAdmins = await userRepo.countActiveSuperAdmins();
  assertCanChangeAdminRole(target, role, { activeSuperAdmins });

  const updated = await adminRepo.updateRole(adminId, role);
  adminLogger.info(
    { changedBy: viewer.u_id, adminId, from: target.role, to: role },
    'Admin role changed'
  );
  return formatAdmin(updated);
};

export const deleteAdmin = async (viewer, adminId) => {
  const target = await adminRepo.findById(adminId);
  if (!target) throw new NotFoundError('Admin');

  const activeSuperAdmins = await userRepo.countActiveSuperAdmins();
  assertCanDeleteAdmin(viewer, target, { activeSuperAdmins });

  await adminRepo.deleteAdminUser(adminId);
  adminLogger.info(
    { deletedBy: viewer.u_id, adminId, role: target.role },
    'Admin account deleted'
  );
};
