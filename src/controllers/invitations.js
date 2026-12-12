import * as invitationService from '../services/invitations.js';

// Create (nested under /posts/:postId)
export const invite = async (req, res) => {
  const invitation = await invitationService.invite(req.user, req.params.postId, req.body);
  res.status(201).json({ status: 'success', data: { invitation } });
};

// List
export const listInvitations = async (req, res) => {
  const data = await invitationService.listInvitations(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

// Status & cancel
export const decline = async (req, res) => {
  const invitation = await invitationService.decline(req.user, req.params.invId, req.body);
  res.status(200).json({ status: 'success', data: { invitation } });
};

export const cancel = async (req, res) => {
  await invitationService.cancel(req.user, req.params.invId);
  res.status(204).send();
};
