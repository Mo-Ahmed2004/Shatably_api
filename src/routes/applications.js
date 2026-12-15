import { Router } from 'express';
import { verifyAuth, allowedTo } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES } from '../utils/constants.js';
import {
  applicationIdParams,
  listApplicationsQuery,
  updateApplicationSchema,
  applicationStatusSchema,
} from '../validations/applicationValidator.js';
import {
  listApplications,
  getApplication,
  updateApplication,
  changeStatus,
} from '../controllers/applications.js';

// Creation is nested under /posts/:postId/applications (routes/posts.js)
const router = Router();

router.use(verifyAuth);

// List & details
/**
 * @desc   List applications scoped to the viewer (provider: own, client: on own posts, admin: all)
 * @route  GET /api/v1/applications
 * @access Private (Authenticated)
 */
router.get('/', validate({ query: listApplicationsQuery }), listApplications);

/**
 * @desc   View an application with its milestones (applicant, post owner, admin)
 * @route  GET /api/v1/applications/:appId
 * @access Private (Authenticated)
 */
router.get('/:appId', validate({ params: applicationIdParams }), getApplication);

// Edit & status
/**
 * @desc   Edit a PENDING application's bid, message, dates or milestones
 * @route  PATCH /api/v1/applications/:appId
 * @access Private (Provider)
 */
router.patch(
  '/:appId',
  allowedTo(ROLES.PROVIDER),
  validate({ params: applicationIdParams, body: updateApplicationSchema }),
  updateApplication
);

/**
 * @desc   Accept / decline (post owner, admin) or withdraw (applicant) an application
 * @route  PATCH /api/v1/applications/:appId/status
 * @access Private (Authenticated)
 */
router.patch(
  '/:appId/status',
  allowedTo(ROLES.CLIENT, ROLES.PROVIDER, ROLES.ADMIN),
  validate({ params: applicationIdParams, body: applicationStatusSchema }),
  changeStatus
);

export default router;
