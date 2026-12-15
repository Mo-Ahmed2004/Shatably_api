import { Router } from 'express';
import {
  verifyAuth,
  allowedTo,
  requireAdminRole,
  resolveMe,
} from '../middlewares/authMiddleware.js';
import { uploadDocs, uploadImages } from '../middlewares/uploadMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES, UPLOADS } from '../utils/constants.js';
import {
  providerIdParams,
  providerDocParams,
  myDocParams,
  portfolioParams,
  portfolioImageParams,
  searchProvidersQuery,
  updateProviderSchema,
  docStatusSchema,
  createPortfolioSchema,
  updatePortfolioSchema,
} from '../validations/providerValidator.js';
import {
  updateMyProfile,
  uploadDocs as uploadProviderDocs,
  deleteDoc,
  createPortfolioItem,
  updatePortfolioItem,
  deletePortfolioItem,
  addPortfolioImages,
  deletePortfolioImage,
  searchProviders,
  getProvider,
  listPortfolio,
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

/**
 * @desc   Create a portfolio item from an own COMPLETED contract, with up to 10 images (multipart)
 * @route  POST /api/v1/providers/me/portfolio
 * @access Private (Provider)
 */
router.post(
  '/me/portfolio',
  allowedTo(ROLES.PROVIDER),
  uploadImages('images', UPLOADS.MAX_PORTFOLIO_IMAGES),
  validate({ body: createPortfolioSchema }),
  createPortfolioItem
);

/**
 * @desc   Edit the title or description of an own portfolio item
 * @route  PATCH /api/v1/providers/me/portfolio/:pid
 * @access Private (Provider)
 */
router.patch(
  '/me/portfolio/:pid',
  allowedTo(ROLES.PROVIDER),
  validate({ params: portfolioParams, body: updatePortfolioSchema }),
  updatePortfolioItem
);

/**
 * @desc   Delete an own portfolio item and its images
 * @route  DELETE /api/v1/providers/me/portfolio/:pid
 * @access Private (Provider)
 */
router.delete(
  '/me/portfolio/:pid',
  allowedTo(ROLES.PROVIDER),
  validate({ params: portfolioParams }),
  deletePortfolioItem
);

/**
 * @desc   Add images to an own portfolio item (at most 10 images in total)
 * @route  POST /api/v1/providers/me/portfolio/:pid/images
 * @access Private (Provider)
 */
router.post(
  '/me/portfolio/:pid/images',
  allowedTo(ROLES.PROVIDER),
  validate({ params: portfolioParams }),
  uploadImages('images', UPLOADS.MAX_PORTFOLIO_IMAGES),
  addPortfolioImages
);

/**
 * @desc   Remove one image from an own portfolio item
 * @route  DELETE /api/v1/providers/me/portfolio/:pid/images/:imageId
 * @access Private (Provider)
 */
router.delete(
  '/me/portfolio/:pid/images/:imageId',
  allowedTo(ROLES.PROVIDER),
  validate({ params: portfolioImageParams }),
  deletePortfolioImage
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

/**
 * @desc   List a visible provider's portfolio items with their images
 * @route  GET /api/v1/providers/:providerId/portfolio
 * @access Private (Authenticated)
 */
router.get(
  '/:providerId/portfolio',
  resolveMe('providerId'),
  validate({ params: providerIdParams }),
  listPortfolio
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
