import { Router } from 'express';
import { verifyAuth, requireAdminRole } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ADMIN_ROLES } from '../utils/constants.js';
import {
  adminIdParams,
  createAdminSchema,
  changeAdminRoleSchema,
  statsQuery,
  reportParams,
  reportQuery,
} from '../validations/adminValidator.js';
import {
  listAdmins,
  createAdmin,
  changeAdminRole,
  deleteAdmin,
  getStats,
  getReport,
} from '../controllers/admin.js';

// Super admins only. Everything moderators may do lives on the shared resource routers.
const router = Router();

router.use(verifyAuth, requireAdminRole(ADMIN_ROLES.SUPER_ADMIN));

// Admin accounts
/**
 * @desc   List admin accounts with their role and status
 * @route  GET /api/v1/admin/admins
 * @access Private (Admin - Super Admin)
 */
router.get('/admins', listAdmins);

/**
 * @desc   Create an admin account
 * @route  POST /api/v1/admin/admins
 * @access Private (Admin - Super Admin)
 */
router.post('/admins', validate({ body: createAdminSchema }), createAdmin);

/**
 * @desc   Change an admin's role (the last active super admin can't be demoted)
 * @route  PATCH /api/v1/admin/admins/:adminId/role
 * @access Private (Admin - Super Admin)
 */
router.patch(
  '/admins/:adminId/role',
  validate({ params: adminIdParams, body: changeAdminRoleSchema }),
  changeAdminRole
);

/**
 * @desc   Delete an admin account (cannot delete own account or the last active super admin)
 * @route  DELETE /api/v1/admin/admins/:adminId
 * @access Private (Admin - Super Admin)
 */
router.delete('/admins/:adminId', validate({ params: adminIdParams }), deleteAdmin);

// Stats & reports
/**
 * @desc   Platform counts and financial stats, optionally for a period
 * @route  GET /api/v1/admin/stats
 * @access Private (Admin - Super Admin)
 */
router.get('/stats', validate({ query: statsQuery }), getStats);

/**
 * @desc   Export tabular or detailed statistical reports (users, posts, contracts, payments, trades, provider-performance) as JSON or a CSV file
 * @route  GET /api/v1/admin/reports/:type
 * @access Private (Admin - Super Admin)
 */
router.get('/reports/:type', validate({ params: reportParams, query: reportQuery }), getReport);

export default router;
