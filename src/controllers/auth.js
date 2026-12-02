import * as authService from '../services/auth.js';
import {
  setAccessCookie,
  setRefreshCookie,
  clearAccessCookie,
  clearRefreshCookie,
} from '../utils/token.js';

export const login = async (req, res) => {
  const { accessToken, rawToken, expiresAt } = await authService.login(req.body, req.ip);

  setAccessCookie(res, accessToken);
  setRefreshCookie(res, rawToken, expiresAt);
  res.json({ status: 'success' });
};

export const refresh = async (req, res) => {
  const { accessToken, rawToken, expiresAt } = await authService.refreshSession(
    req.cookies.refreshToken,
    req.ip
  );

  setAccessCookie(res, accessToken);
  setRefreshCookie(res, rawToken, expiresAt);
  res.json({ status: 'success' });
};

export const logout = async (req, res) => {
  await authService.logout(req.cookies.refreshToken);
  clearAccessCookie(res);
  clearRefreshCookie(res);
  res.status(204).send();
};

//TODO : add forgot password , signup endpoints
