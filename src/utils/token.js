import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const REFRESH_COOKIE_NAME = 'refreshToken';
const ACCESS_COOKIE_NAME = 'accessToken';
const ACCESS_COOKIE_PATH = '/api/v1';
const REFRESH_COOKIE_PATH = '/api/v1/auth';

const getCookieOptions = (path) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.COOKIE_SAME_SITE || 'strict',
  path,
});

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
    ...getCookieOptions(REFRESH_COOKIE_PATH),
    expires: expiresAt,
  });
};

export const clearRefreshCookie = (res) => {
  res.clearCookie(REFRESH_COOKIE_NAME, getCookieOptions(REFRESH_COOKIE_PATH));
};

export const setAccessCookie = (res, accessToken) => {
  const { exp } = jwt.decode(accessToken) || {};
  if (!Number.isFinite(exp)) {
    throw new Error('Access token must include an expiration');
  }

  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    ...getCookieOptions(ACCESS_COOKIE_PATH),
    maxAge: Math.max(0, exp * 1000 - Date.now()),
  });
};

export const clearAccessCookie = (res) => {
  res.clearCookie(ACCESS_COOKIE_NAME, getCookieOptions(ACCESS_COOKIE_PATH));
};