import { Router } from 'express';
import { verifyAuth, allowedTo } from '../middlewares/authMiddleware.js';
import { uploadImages } from '../middlewares/uploadMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import { ROLES, UPLOADS } from '../utils/constants.js';
import {
  postIdParams,
  postPhotoParams,
  listPostsQuery,
  createPostSchema,
  updatePostSchema,
  postStatusSchema,
} from '../validations/postValidator.js';
import {
  listPosts,
  listRecommended,
  createPost,
  getPost,
  updatePost,
  changeStatus,
  addPhotos,
  deletePhoto,
} from '../controllers/posts.js';
import { createApplicationSchema } from '../validations/applicationValidator.js';
import { createInvitationSchema } from '../validations/invitationValidator.js';
import { apply } from '../controllers/applications.js';
import { invite } from '../controllers/invitations.js';

const router = Router();

router.use(verifyAuth); // every post route needs a logged-in user

// Lists (static routes must be registered before /:postId)
/**
 * @desc   List posts scoped to the viewer (client: own, provider: OPEN, admin: all)
 * @route  GET /api/v1/posts
 * @access Private (Authenticated)
 */
router.get('/', validate({ query: listPostsQuery }), listPosts);

/**
 * @desc   List OPEN posts matching the provider's trades, ranked by city and trade overlap
 * @route  GET /api/v1/posts/recommended
 * @access Private (Provider)
 */
router.get('/recommended', allowedTo(ROLES.PROVIDER), listRecommended);

// Create
/**
 * @desc   Create a job post with trades and up to 10 photos (multipart)
 * @route  POST /api/v1/posts
 * @access Private (Client)
 */
router.post(
  '/',
  allowedTo(ROLES.CLIENT),
  uploadImages('photos', UPLOADS.MAX_POST_PHOTOS),
  validate({ body: createPostSchema }),
  createPost
);

// Details, edit & status
/**
 * @desc   View post details and the viewer's action permissions
 * @route  GET /api/v1/posts/:postId
 * @access Private (Authenticated)
 */
router.get('/:postId', validate({ params: postIdParams }), getPost);

/**
 * @desc   Edit an OPEN post that has no accepted application
 * @route  PATCH /api/v1/posts/:postId
 * @access Private (Client)
 */
router.patch(
  '/:postId',
  allowedTo(ROLES.CLIENT),
  validate({ params: postIdParams, body: updatePostSchema }),
  updatePost
);

/**
 * @desc   Change a post's status through the jobPost transitions table
 * @route  PATCH /api/v1/posts/:postId/status
 * @access Private (Client, Admin)
 */
router.patch(
  '/:postId/status',
  allowedTo(ROLES.CLIENT, ROLES.ADMIN),
  validate({ params: postIdParams, body: postStatusSchema }),
  changeStatus
);

// Photos
/**
 * @desc   Add photos to an OPEN post (at most 10 photos in total)
 * @route  POST /api/v1/posts/:postId/photos
 * @access Private (Client)
 */
router.post(
  '/:postId/photos',
  allowedTo(ROLES.CLIENT),
  validate({ params: postIdParams }),
  uploadImages('photos', UPLOADS.MAX_POST_PHOTOS),
  addPhotos
);

/**
 * @desc   Remove a photo from an OPEN post
 * @route  DELETE /api/v1/posts/:postId/photos/:photoId
 * @access Private (Client)
 */
router.delete(
  '/:postId/photos/:photoId',
  allowedTo(ROLES.CLIENT),
  validate({ params: postPhotoParams }),
  deletePhoto
);

// Nested hiring creation (handled by the applications / invitations modules)
/**
 * @desc   Apply to an OPEN post with a bid and milestones (also accepts a pending invitation)
 * @route  POST /api/v1/posts/:postId/applications
 * @access Private (Provider)
 */
router.post(
  '/:postId/applications',
  allowedTo(ROLES.PROVIDER),
  validate({ params: postIdParams, body: createApplicationSchema }),
  apply
);

/**
 * @desc   Invite a verified provider to an own OPEN post
 * @route  POST /api/v1/posts/:postId/invitations
 * @access Private (Client)
 */
router.post(
  '/:postId/invitations',
  allowedTo(ROLES.CLIENT),
  validate({ params: postIdParams, body: createInvitationSchema }),
  invite
);

export default router;
