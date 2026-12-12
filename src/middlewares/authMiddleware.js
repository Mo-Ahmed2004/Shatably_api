import { AppError } from '../utils/customError.js';
import { verifyAccessToken } from '../utils/token.js';
import { ROLES } from '../utils/constants.js';
import logger from '../utils/logger.js';
import * as adminService from '../services/admins.js';

const authMiddlewareLogger = logger.child({ layer: 'middleware', module: 'auth' });
const FORBIDDEN_MESSAGE = 'You do not have permission to perform this action';

// Verifies the HttpOnly accessToken cookie and attaches { u_id, role } to req.user for protected routes.
export const verifyAuth = (req, res, next) => {
  const token = req.cookies?.accessToken;
  if (!token) {
    return next(new AppError('Authentication required', 401));
  }

  let decoded;
  try {
    decoded = verifyAccessToken(token);
  } catch {
    return next(new AppError('Invalid or expired access token', 401));
  }

  req.user = {
    u_id: decoded.sub,
    role: decoded.role,
  };
  return next();
};

export const allowedTo = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required', 401));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError(FORBIDDEN_MESSAGE, 403));
    }

    return next();
  };
};


// Admin sub-role guard chacks admin role and weather active or not
export const requireAdminRole = (...adminRoles) => async (req, res, next) => {
  if (req.user?.role !== ROLES.ADMIN) {
    authMiddlewareLogger.warn(
      { userId: req.user?.u_id, requiredRoles: adminRoles },
      'Admin access denied: not an admin account'
    );
    return next(new AppError(FORBIDDEN_MESSAGE, 403));
  }

  const admin = await adminService.getActiveAdmin(req.user.u_id);
  if (!admin) {
    authMiddlewareLogger.warn(
      { userId: req.user.u_id, requiredRoles: adminRoles },
      'Admin access denied: admin missing or inactive'
    );
    return next(new AppError(FORBIDDEN_MESSAGE, 403));
  }

  req.user.adminRole = admin.role;
  if (adminRoles.length && !adminRoles.includes(admin.role)) {
    authMiddlewareLogger.warn(
      { userId: req.user.u_id, requiredRoles: adminRoles, adminRole: admin.role },
      'Admin access denied: insufficient admin role'
    );
    return next(new AppError(FORBIDDEN_MESSAGE, 403));
  }
  return next();
};


export const resolveMe = (param) => (req, res, next) => {
  if (req.params?.[param] === 'me' && req.user?.u_id) req.params[param] = req.user.u_id;
  return next();
};
