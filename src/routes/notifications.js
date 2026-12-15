import express from 'express';
import { verifyAuth } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import {
  notificationIdParams,
  listNotificationsQuery,
} from '../validations/notificationValidator.js';
import { listMine, unreadCount, markRead } from '../controllers/notifications.js';

const router = express.Router();

// All notification routes require authentication (personal per user, admins included)
router.use(verifyAuth);

// Static routes before /:notificationId

/**
 * @desc   List authenticated user's notifications (newest first, paginated)
 * @route  GET /api/v1/notifications
 * @access Private (Authenticated)
 */
router.get('/', validate({ query: listNotificationsQuery }), listMine);

/**
 * @desc   Get authenticated user's unread notifications count (bell badge)
 * @route  GET /api/v1/notifications/unread-count
 * @access Private (Authenticated)
 */
router.get('/unread-count', unreadCount);

/**
 * @desc   Mark a single notification as read (owner only)
 * @route  PATCH /api/v1/notifications/:notificationId/read
 * @access Private (Authenticated)
 */
router.patch('/:notificationId/read', validate({ params: notificationIdParams }), markRead);

export default router;
