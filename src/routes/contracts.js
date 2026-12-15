import { Router } from 'express';
import { verifyAuth, allowedTo, requireAdminRole } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES } from '../utils/constants.js';
import {
  contractIdParams,
  milestoneParams,
  listContractsQuery,
  contractStatusSchema,
  milestoneStatusSchema,
} from '../validations/contractValidator.js';
import { createReviewSchema } from '../validations/reviewValidator.js';
import {
  listContracts,
  getContract,
  changeContractStatus,
  changeMilestoneStatus,
} from '../controllers/contracts.js';
import { createReview } from '../controllers/reviews.js';

// Contracts are created automatically when an application is accepted (Phase 3).
const router = Router();

router.use(verifyAuth);

// List & details
/**
 * @desc   List contracts scoped to the viewer (client: own posts, provider: own, admin: all)
 * @route  GET /api/v1/contracts
 * @access Private (Authenticated)
 */
router.get('/', validate({ query: listContractsQuery }), listContracts);

/**
 * @desc   View shared contract details with milestones, payment summaries and permissions
 * @route  GET /api/v1/contracts/:contractId
 * @access Private (Authenticated)
 */
router.get('/:contractId', validate({ params: contractIdParams }), getContract);

// Nested review creation (handled by the reviews module)
/**
 * @desc   Review a COMPLETED contract (one review per contract) and recompute the provider's rating
 * @route  POST /api/v1/contracts/:contractId/review
 * @access Private (Client)
 */
router.post(
  '/:contractId/review',
  allowedTo(ROLES.CLIENT),
  validate({ params: contractIdParams, body: createReviewSchema }),
  createReview
);

// Status transitions
/**
 * @desc   Admin override to terminate or force-complete an active contract
 * @route  PATCH /api/v1/contracts/:contractId/status
 * @access Private (Admin - Moderator, Super Admin)
 */
router.patch(
  '/:contractId/status',
  requireAdminRole(),
  validate({ params: contractIdParams, body: contractStatusSchema }),
  changeContractStatus
);

/**
 * @desc   Advance a milestone through its lifecycle (provider: start/submit, client: confirm/reject, admin: any)
 * @route  PATCH /api/v1/contracts/:contractId/milestones/:milestoneId/status
 * @access Private (Authenticated)
 */
router.patch(
  '/:contractId/milestones/:milestoneId/status',
  allowedTo(ROLES.CLIENT, ROLES.PROVIDER, ROLES.ADMIN),
  validate({ params: milestoneParams, body: milestoneStatusSchema }),
  changeMilestoneStatus
);

export default router;
