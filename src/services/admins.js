import * as adminRepo from '../repositories/admins.js';
import logger from '../utils/logger.js';

const adminLogger = logger.child({ layer: 'service', module: 'admins' });

// Queries
// Returns { u_id, role } for an existing admin whose account is ACTIVE, otherwise null.
export const getActiveAdmin = async (u_id) => {
  const admin = await adminRepo.findActiveAdminById(u_id);
  if (!admin) adminLogger.debug({ userId: u_id }, 'No active admin found');
  return admin;
};
