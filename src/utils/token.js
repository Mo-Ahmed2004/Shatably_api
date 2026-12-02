import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const REFRESH_COOKIE_NAME = 'refreshToken';

export const signAccessToken = (payload) => {
  return jwt.sign(payload, process.env.JWT_ACCESS_SECRET, {
    expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
  });
};

export const verifyAccessToken = (token) => {
  return jwt.verify(token, process.env.JWT_ACCESS_SECRET);
};

export const hashToken = (rawToken) => {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
};

export const generateRefreshToken = () => {
  const rawToken = crypto.randomBytes(64).toString('hex');
  const tokenHash = hashToken(rawToken);
  const days = Number(process.env.REFRESH_TOKEN_EXPIRES_DAYS || 7);
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  return { rawToken, tokenHash, expiresAt };
};

export const setRefreshCookie = (res, rawToken, expiresAt) => {
  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    httpOnly: true,                                      // JS cannot access via document.cookie
    secure: process.env.NODE_ENV === 'production',       // HTTPS-only in production
    sameSite: 'strict',                                  // Protects against CSRF
    path: '/api/auth',                                   // Only sent to auth endpoints
    expires: expiresAt,
  });
};

export const clearRefreshCookie = (res) => {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api/auth',
  }); 
};