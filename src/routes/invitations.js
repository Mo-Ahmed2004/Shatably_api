import { Router } from 'express';
import { verifyAuth, allowedTo } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES } from '../utils/constants.js';
import {
  invitationIdParams,
  listInvitationsQuery,
  invitationStatusSchema,
} from '../validations/invitationValidator.js';
import { listInvitations, decline, cancel } from '../controllers/invitations.js';

// Creation is nested under /posts/:postId/invitations (routes/posts.js)
const router = Router();

router.use(verifyAuth);

// List
/**
 * @desc   List invitations scoped to the viewer (provider: received, client: sent, admin: all)
 * @route  GET /api/v1/invitations
 * @access Private (Authenticated)
 */
router.get('/', validate({ query: listInvitationsQuery }), listInvitations);

// Status & cancel
/**
 * @desc   Decline a received invitation (accepting = applying to the post)
 * @route  PATCH /api/v1/invitations/:invId/status
 * @access Private (Provider)
 */
router.patch(
  '/:invId/status',
  allowedTo(ROLES.PROVIDER),
  validate({ params: invitationIdParams, body: invitationStatusSchema }),
  decline
);

/**
 * @desc   Cancel a PENDING invitation the client sent
 * @route  DELETE /api/v1/invitations/:invId
 * @access Private (Client)
 */
router.delete(
  '/:invId',
  allowedTo(ROLES.CLIENT),
  validate({ params: invitationIdParams }),
  cancel
);

export default router;
