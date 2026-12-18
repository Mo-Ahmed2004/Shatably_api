import * as userService from '../services/users.js';
import { clearAccessCookie, clearRefreshCookie } from '../utils/token.js';

// Own profile
export const updateMe = async (req, res) => {
  const user = await userService.updateMe(req.user, req.body);
  res.status(200).json({ status: 'success', data: { user } });
};

// The account (and its sessions) no longer exists, so the auth cookies are cleared too
export const deleteMe = async (req, res) => {
  await userService.deleteMe(req.user, req.body);
  clearAccessCookie(res);
  clearRefreshCookie(res);
  res.status(204).send();
};

// Admin user management
export const listUsers = async (req, res) => {
  const data = await userService.listUsers(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

export const getUser = async (req, res) => {
  const user = await userService.getUser(req.user, req.params.userId);
  res.status(200).json({ status: 'success', data: { user } });
};

export const changeStatus = async (req, res) => {
  const user = await userService.changeStatus(req.user, req.params.userId, req.body);
  res.status(200).json({ status: 'success', data: { user } });
};
