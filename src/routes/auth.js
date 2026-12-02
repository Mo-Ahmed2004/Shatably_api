import { Router } from 'express';
import validate from '../middlewares/validatorMiddleware.js';
import { loginSchema } from '../validations/authValidator.js';
import { login, refresh, logout } from '../controllers/authController.js';

const router = Router();

router.post('/login', validate({ body: loginSchema }), login);
router.post('/refresh', refresh);
router.post('/logout', logout);

///Task :add forget password




export default router;