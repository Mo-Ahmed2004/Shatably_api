import { Router } from 'express';
import { verifyAuth, requireAdminRole } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import {
  userIdParams,
  listUsersQuery,
  updateMeSchema,
  userStatusSchema,
} from '../validations/userValidator.js';
import {
  updateMe,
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
