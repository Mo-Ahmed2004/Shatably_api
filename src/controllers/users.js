import * as userService from '../services/users.js';

// Own profile
export const updateMe = async (req, res) => {
  const user = await userService.updateMe(req.user, req.body);
  res.status(200).json({ status: 'success', data: { user } });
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
