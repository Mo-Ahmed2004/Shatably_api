import * as authService from '../services/authService.js';
import { setRefreshCookie, clearRefreshCookie } from '../utils/tokens.js';

export const login = async (req, res) => {
  const { accessToken, rawToken, expiresAt } = await authService.login(req.body, req.ip);

  setRefreshCookie(res, rawToken, expiresAt);
  res.json({ status: 'success', accessToken });
};

export const refresh = async (req, res) => {
  const { accessToken, rawToken, expiresAt } = await authService.refreshSession(
    req.cookies.refreshToken,
    req.ip
  );

  setRefreshCookie(res, rawToken, expiresAt);
  res.json({ status: 'success', accessToken });
};

export const logout = async (req, res) => {
  await authService.logout(req.cookies.refreshToken);
  clearRefreshCookie(res);
  res.status(204).send();
};
