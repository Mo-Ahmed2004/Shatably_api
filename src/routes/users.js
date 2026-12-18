import { Router } from 'express';
import { verifyAuth, allowedTo, requireAdminRole } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES } from '../utils/constants.js';
import {
  userIdParams,
  listUsersQuery,
  updateMeSchema,
  deleteMeSchema,
  userStatusSchema,
} from '../validations/userValidator.js';
import {
  updateMe,
  deleteMe,
  listUsers,
  getUser,
  changeStatus,
} from '../controllers/users.js';

const router = Router();

// Own profile
/**
 * @desc   Update the authenticated user's profile fields
 * @route  PATCH /api/v1/users/me
 * @access Private (Authenticated)
 */
router.patch('/me', verifyAuth, validate({ body: updateMeSchema }), updateMe);

/**
 * @desc   Permanently delete the authenticated client/provider account (password confirmation required)
 * @route  DELETE /api/v1/users/me
 * @access Private (Client, Provider)
 */
router.delete(
  '/me',
  verifyAuth,
  allowedTo(ROLES.CLIENT, ROLES.PROVIDER),
  validate({ body: deleteMeSchema }),
  deleteMe
);

// Admin user management
/**
 * @desc   List all users with optional role, status, and search filters
 * @route  GET /api/v1/users
 * @access Private (Admin - Moderator, Super Admin)
 */
router.get('/', verifyAuth, requireAdminRole(), validate({ query: listUsersQuery }), listUsers);

/**
 * @desc   Get a single user's profile and role summary by ID
 * @route  GET /api/v1/users/:userId
 * @access Private (Admin - Moderator, Super Admin)
 */
router.get(
  '/:userId',
  verifyAuth,
  requireAdminRole(),
  validate({ params: userIdParams }),
  getUser
);

/**
 * @desc   Change a user's account status (ACTIVE, SUSPENDED, BANNED)
 * @route  PATCH /api/v1/users/:userId/status
 * @access Private (Admin - Moderator, Super Admin)
 */
router.patch(
  '/:userId/status',
  verifyAuth,
  requireAdminRole(),
  validate({ params: userIdParams, body: userStatusSchema }),
  changeStatus
);

export default router;
