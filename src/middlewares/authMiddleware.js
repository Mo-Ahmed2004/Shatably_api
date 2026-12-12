import { AppError } from '../utils/customError.js';
import { verifyAccessToken } from '../utils/token.js';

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
      return next(new AppError('You do not have permission to perform this action', 403));
    }

    return next();
  };
};
