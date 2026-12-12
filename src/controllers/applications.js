import * as applicationService from '../services/applications.js';

// Create (nested under /posts/:postId)
export const apply = async (req, res) => {
  const application = await applicationService.apply(req.user, req.params.postId, req.body);
  res.status(201).json({ status: 'success', data: { application } });
};

// List & details
export const listApplications = async (req, res) => {
  const data = await applicationService.listApplications(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

export const getApplication = async (req, res) => {
  const data = await applicationService.getApplication(req.user, req.params.appId);
  res.status(200).json({ status: 'success', data });
};

// Edit & status
export const updateApplication = async (req, res) => {
  const application = await applicationService.updateApplication(
    req.user,
    req.params.appId,
    req.body
  );
  res.status(200).json({ status: 'success', data: { application } });
};

export const changeStatus = async (req, res) => {
  const application = await applicationService.changeStatus(req.user, req.params.appId, req.body);
  res.status(200).json({ status: 'success', data: { application } });
};
