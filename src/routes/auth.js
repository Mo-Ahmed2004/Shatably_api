import { Router } from 'express';
import validate from '../middlewares/validatorMiddleware.js';
import {
  clientSignupSchema,
  providerSignupSchema,
  loginSchema,
  requestPasswordResetSchema,
  resetPasswordSchema,
} from '../validations/authValidator.js';
import {
  signupClient,
  signupProvider,
  login,
  refresh,
  logout,
  requestPasswordReset,
  resetPassword,
} from '../controllers/auth.js';

const router = Router();

router.post('/signup/client', validate({ body: clientSignupSchema }), signupClient);
router.post('/signup/provider', validate({ body: providerSignupSchema }), signupProvider);
router.post('/login', validate({ body: loginSchema }), login);
router.post('/refresh', refresh);
router.post('/logout', logout);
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

export default router;
