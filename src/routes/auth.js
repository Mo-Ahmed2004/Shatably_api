import { Router } from 'express';
import validate from '../middlewares/validatorMiddleware.js';
import {
  loginSchema,
  requestPasswordResetSchema,
  resetPasswordSchema,
} from '../validations/authValidator.js';
import {
  login,
  refresh,
  logout,
  requestPasswordReset,
  resetPassword,
} from '../controllers/auth.js';

const router = Router();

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
