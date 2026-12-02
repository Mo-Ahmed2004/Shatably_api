import { AppError } from '../utils/customError.js';
import { verifyAccessToken } from '../utils/token.js';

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

  req.user = { u_id: decoded.sub };
  return next();
};

// TODO: Complete allowed To logic
export const allowedTo = (req , res , next) => {
  
}
