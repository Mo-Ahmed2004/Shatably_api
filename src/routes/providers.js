import { Router } from 'express';
import {
  verifyAuth,
  allowedTo,
  requireAdminRole,
  resolveMe,
} from '../middlewares/authMiddleware.js';
import { uploadDocs } from '../middlewares/uploadMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES, UPLOADS } from '../utils/constants.js';
import {
  providerIdParams,
  providerDocParams,
  myDocParams,
  searchProvidersQuery,
  updateProviderSchema,
  docStatusSchema,
} from '../validations/providerValidator.js';
import {
  updateMyProfile,
  uploadDocs as uploadProviderDocs,
  deleteDoc,
  searchProviders,
  getProvider,
  listDocs,
  getDocFile,
  changeDocStatus,
} from '../controllers/providers.js';

const router = Router();

router.use(verifyAuth);

// Static /me routes (must be registered before /:providerId)
/**
 * @desc   Update the authenticated provider's profile, trades, and subtype fields
 * @route  PATCH /api/v1/providers/me
 * @access Private (Provider)
 */
router.patch(
  '/me',
  allowedTo(ROLES.PROVIDER),
  validate({ body: updateProviderSchema }),
  updateMyProfile
);

/**
 * @desc   Upload one or more provider verification documents
 * @route  POST /api/v1/providers/me/docs
 * @access Private (Provider)
 */
router.post(
  '/me/docs',
  allowedTo(ROLES.PROVIDER),
  uploadDocs('docs', UPLOADS.MAX_DOCS_PER_UPLOAD),
  uploadProviderDocs
);

/**
 * @desc   Delete one of the authenticated provider's verification documents before approval
 * @route  DELETE /api/v1/providers/me/docs/:docId
 * @access Private (Provider)
 */
router.delete(
  '/me/docs/:docId',
  allowedTo(ROLES.PROVIDER),
  validate({ params: myDocParams }),
  deleteDoc
);

// Provider search & profile
/**
 * @desc   Search and list providers with filters and viewer-based visibility scope
 * @route  GET /api/v1/providers
 * @access Private (Authenticated)
 */
router.get('/', validate({ query: searchProvidersQuery }), searchProviders);

/**
 * @desc   View a provider's profile and viewer action permissions
 * @route  GET /api/v1/providers/:providerId
 * @access Private (Authenticated)
 */
router.get(
  '/:providerId',
  resolveMe('providerId'),
  validate({ params: providerIdParams }),
  getProvider
);

// Admin verification documents & status
/**
 * @desc   List verification document metadata for a provider
 * @route  GET /api/v1/providers/:providerId/docs
 * @access Private (Admin - Moderator, Super Admin)
 */
router.get(
  '/:providerId/docs',
  requireAdminRole(),
  validate({ params: providerIdParams }),
  listDocs
);

/**
 * @desc   Redirect to a short-lived presigned URL for a provider's verification document
 * @route  GET /api/v1/providers/:providerId/docs/:docId/file
 * @access Private (Admin - Moderator, Super Admin)
 */
router.get(
  '/:providerId/docs/:docId/file',
  requireAdminRole(),
  validate({ params: providerDocParams }),
  getDocFile
);

/**
 * @desc   Approve or reject a provider's verification documents
 * @route  PATCH /api/v1/providers/:providerId/doc-status
 * @access Private (Admin - Moderator, Super Admin)
 */
router.patch(
  '/:providerId/doc-status',
  requireAdminRole(),
  validate({ params: providerIdParams, body: docStatusSchema }),
  changeDocStatus
);

export default router;
