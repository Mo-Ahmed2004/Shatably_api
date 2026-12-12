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

router.post('/signup/client', validate({ body: clientSignupSchema }), signupClient);
router.post('/signup/provider', validate({ body: providerSignupSchema }), signupProvider);
router.post('/login', validate({ body: loginSchema }), login);
router.post('/refresh', refresh);
router.post('/logout', logout);
router.get('/me', verifyAuth, getMe);
router.post(
  '/request-password-reset',
  validate({ body: requestPasswordResetSchema }),
  requestPasswordReset
);
router.post(
  '/reset-password',
  validate({ body: resetPasswordSchema }),
  resetPassword
);
router.post(
  '/change-password',
  verifyAuth,
  validate({ body: changePasswordSchema }),
  changePassword
);

export default router;
