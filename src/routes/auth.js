import { Router } from 'express';
import { verifyAuth } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import {
  clientSignupSchema,
  providerSignupSchema,
  loginSchema,
  requestPasswordResetSchema,
  resetPasswordSchema,
  changePasswordSchema,
} from '../validations/authValidator.js';
import {
  signupClient,
  signupProvider,
  login,
  refresh,
  logout,
  getMe,
  requestPasswordReset,
  resetPassword,
  changePassword,
} from '../controllers/auth.js';

const router = Router();

// Registration
/**
 * @desc   Register a new client account and start an authenticated session
 * @route  POST /api/v1/auth/signup/client
 * @access Public
 */
router.post('/signup/client', validate({ body: clientSignupSchema }), signupClient);

/**
 * @desc   Register a new provider account (tradesperson or company) and start an authenticated session
 * @route  POST /api/v1/auth/signup/provider
 * @access Public
 */
router.post('/signup/provider', validate({ body: providerSignupSchema }), signupProvider);

// Session management
/**
 * @desc   Authenticate with email/phone and password and set auth cookies
 * @route  POST /api/v1/auth/login
 * @access Public
 */
router.post('/login', validate({ body: loginSchema }), login);

/**
 * @desc   Rotate the refresh token cookie and issue a new access token cookie
 * @route  POST /api/v1/auth/refresh
 * @access Public (Refresh Cookie)
 */
router.post('/refresh', refresh);

/**
 * @desc   Revoke the current refresh token and clear auth cookies
 * @route  POST /api/v1/auth/logout
 * @access Public
 */
router.post('/logout', logout);

/**
 * @desc   Get the currently authenticated user's profile
 * @route  GET /api/v1/auth/me
 * @access Private (Authenticated)
 */
router.get('/me', verifyAuth, getMe);

// Password management
/**
 * @desc   Request a password reset email with a one-time reset token
 * @route  POST /api/v1/auth/request-password-reset
 * @access Public
 */
router.post(
  '/request-password-reset',
  validate({ body: requestPasswordResetSchema }),
  requestPasswordReset
);

/**
 * @desc   Reset password using a valid reset token and clear auth cookies
 * @route  POST /api/v1/auth/reset-password
 * @access Public
 */
router.post(
  '/reset-password',
  validate({ body: resetPasswordSchema }),
  resetPassword
);

/**
 * @desc   Change the authenticated user's password and clear auth cookies
 * @route  POST /api/v1/auth/change-password
 * @access Private (Authenticated)
 */
router.post(
  '/change-password',
  verifyAuth,
  validate({ body: changePasswordSchema }),
  changePassword
);

export default router;
