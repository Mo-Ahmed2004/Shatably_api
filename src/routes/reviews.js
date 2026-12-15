import { Router } from 'express';
import { verifyAuth, allowedTo, requireAdminRole } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES } from '../utils/constants.js';
import {
  reviewIdParams,
  listReviewsQuery,
  updateReviewSchema,
  reviewStatusSchema,
} from '../validations/reviewValidator.js';
import { listReviews, updateReview, changeReviewStatus } from '../controllers/reviews.js';

// Reviews are created through POST /api/v1/contracts/:contractId/review (routes/contracts.js).
const router = Router();

router.use(verifyAuth);

// List & edit
/**
 * @desc   List reviews, optionally for one provider (non-admins only see published reviews)
 * @route  GET /api/v1/reviews
 * @access Private (Authenticated)
 */
router.get('/', validate({ query: listReviewsQuery }), listReviews);

/**
 * @desc   Edit the authenticated client's own review and recompute the provider's rating
 * @route  PATCH /api/v1/reviews/:reviewId
 * @access Private (Client)
 */
router.patch(
  '/:reviewId',
  allowedTo(ROLES.CLIENT),
  validate({ params: reviewIdParams, body: updateReviewSchema }),
  updateReview
);

// Status transitions
/**
 * @desc   Publish or unpublish a review and recompute the provider's rating
 * @route  PATCH /api/v1/reviews/:reviewId/status
 * @access Private (Admin - Moderator, Super Admin)
 */
router.patch(
  '/:reviewId/status',
  requireAdminRole(),
  validate({ params: reviewIdParams, body: reviewStatusSchema }),
  changeReviewStatus
);

export default router;
