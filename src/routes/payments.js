import { Router } from 'express';
import { verifyAuth, allowedTo, requireAdminRole } from '../middlewares/authMiddleware.js';
import { uploadImage } from '../middlewares/uploadMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES } from '../utils/constants.js';
import {
  paymentIdParams,
  listPaymentsQuery,
  paymentStatusSchema,
} from '../validations/paymentValidator.js';
import {
  listPayments,
  uploadProof,
  getProofFile,
  reviewPayment,
} from '../controllers/payments.js';

// Payments are created automatically when a milestone becomes COMPLETED (Phase 4); no endpoint creates payments directly.
const router = Router();

router.use(verifyAuth);

// List
/**
 * @desc   List payments scoped to the viewer (client: own contracts, provider: own contracts read-only, admin: all)
 * @route  GET /api/v1/payments
 * @access Private (Authenticated)
 */
router.get(
  '/',
  allowedTo(ROLES.CLIENT, ROLES.PROVIDER, ROLES.ADMIN),
  validate({ query: listPaymentsQuery }),
  listPayments
);

// Proof upload & retrieval
/**
 * @desc   Upload a proof-of-payment image for an unpaid or rejected payment
 * @route  POST /api/v1/payments/:paymentId/verification
 * @access Private (Client)
 */
router.post(
  '/:paymentId/verification',
  allowedTo(ROLES.CLIENT),
  validate({ params: paymentIdParams }),
  uploadImage('proof'),
  uploadProof
);

/**
 * @desc   Redirect to a short-lived presigned URL for a private payment proof image
 * @route  GET /api/v1/payments/:paymentId/verification
 * @access Private (Client, Admin)
 */
router.get(
  '/:paymentId/verification',
  allowedTo(ROLES.CLIENT, ROLES.ADMIN),
  validate({ params: paymentIdParams }),
  getProofFile
);

// Admin verification
/**
 * @desc   Approve or reject a submitted payment proof (or reject a previously completed payment)
 * @route  PATCH /api/v1/payments/:paymentId/status
 * @access Private (Admin - Moderator, Super Admin)
 */
router.patch(
  '/:paymentId/status',
  requireAdminRole(),
  validate({ params: paymentIdParams, body: paymentStatusSchema }),
  reviewPayment
);

export default router;
