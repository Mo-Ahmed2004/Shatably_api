import * as authService from '../services/auth.js';
import {
  setAccessCookie,
  setRefreshCookie,
  clearAccessCookie,
  clearRefreshCookie,
} from '../utils/token.js';

// Signing up also logs the user in (same cookies as /login)
const sendSignupResponse = (res, { user, accessToken, rawToken, expiresAt }) => {
  setAccessCookie(res, accessToken);
  setRefreshCookie(res, rawToken, expiresAt);
  res.status(201).json({ status: 'success', data: { user } });
};

export const signupClient = async (req, res) => {
  const result = await authService.signupClient(req.body, req.ip);
  sendSignupResponse(res, result);
};

export const signupProvider = async (req, res) => {
  const result = await authService.signupProvider(req.body, req.ip);
  sendSignupResponse(res, result);
};


//Log-in/out
export const login = async (req, res) => {
  const { accessToken, rawToken, expiresAt } = await authService.login(req.body, req.ip);

  setAccessCookie(res, accessToken);
  setRefreshCookie(res, rawToken, expiresAt);
  res.json({ status: 'success' });
};

export const logout = async (req, res) => {
  await authService.logout(req.cookies?.refreshToken);
  clearAccessCookie(res);
  clearRefreshCookie(res);
  res.status(204).send();
};

export const refresh = async (req, res) => {
  try {
    const { accessToken, rawToken, expiresAt } = await authService.refreshSession(
      req.cookies?.refreshToken,
      req.ip
    );

    setAccessCookie(res, accessToken);
    setRefreshCookie(res, rawToken, expiresAt);
    res.json({ status: 'success' });
  } catch (err) {
    clearAccessCookie(res);
    clearRefreshCookie(res);
    throw err;
  }
};

// Returns the authenticated user's profile from the verified accessToken cookie (used by the frontend to restore state on page refresh).
export const getMe = async (req, res) => {
  const user = await authService.getMe(req.user.u_id);
  res.status(200).json({ status: 'success', data: { user } });
};


//Forgot Password
export const requestPasswordReset = async (req, res) => {
  await authService.requestPasswordReset(req.body.email);
  res.status(200).json({
    status: 'success',
    message: 'If an account with that email exists, a password reset link has been sent.',
  });
};

export const resetPassword = async (req, res) => {
  await authService.resetPassword(req.body);
  clearAccessCookie(res);
  clearRefreshCookie(res);
  res.status(200).json({
    status: 'success',
    message: 'Password has been reset successfully.',
  });
};

export const changePassword = async (req, res) => {
  await authService.changePassword(req.user.u_id, req.body);
  clearAccessCookie(res);
  clearRefreshCookie(res);
  res.status(200).json({
    status: 'success',
    message: 'Password changed successfully. Please log in again.',
  });
};
