import * as providerService from '../services/providers.js';
import * as portfolioService from '../services/portfolio.js';

// Own profile & docs
export const updateMyProfile = async (req, res) => {
  const provider = await providerService.updateMyProfile(req.user, req.body);
  res.status(200).json({ status: 'success', data: { provider } });
};

export const uploadDocs = async (req, res) => {
  const docs = await providerService.uploadDocs(req.user, req.files);
  res.status(201).json({ status: 'success', data: { docs } });
};

export const deleteDoc = async (req, res) => {
  await providerService.deleteDoc(req.user, req.params.docId);
  res.status(204).send();
};

// Own portfolio
export const createPortfolioItem = async (req, res) => {
  const item = await portfolioService.createItem(req.user, req.body, req.files);
  res.status(201).json({ status: 'success', data: { item } });
};

export const updatePortfolioItem = async (req, res) => {
  const item = await portfolioService.updateItem(req.user, req.params.pid, req.body);
  res.status(200).json({ status: 'success', data: { item } });
};

export const deletePortfolioItem = async (req, res) => {
  await portfolioService.deleteItem(req.user, req.params.pid);
  res.status(204).send();
};

export const addPortfolioImages = async (req, res) => {
  const item = await portfolioService.addImages(req.user, req.params.pid, req.files);
  res.status(201).json({ status: 'success', data: { item } });
};

export const deletePortfolioImage = async (req, res) => {
  await portfolioService.deleteImage(req.user, req.params.pid, req.params.imageId);
  res.status(204).send();
};

// Search & profile
export const searchProviders = async (req, res) => {
  const data = await providerService.searchProviders(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

export const getProvider = async (req, res) => {
  const data = await providerService.getProvider(req.user, req.params.providerId);
  res.status(200).json({ status: 'success', data });
};

export const listPortfolio = async (req, res) => {
  const items = await portfolioService.listPortfolio(req.user, req.params.providerId);
  res.status(200).json({ status: 'success', data: { items } });
};

// Admin verification docs & status
export const listDocs = async (req, res) => {
  const docs = await providerService.listDocs(req.user, req.params.providerId);
  res.status(200).json({ status: 'success', data: { docs } });
};

export const getDocFile = async (req, res) => {
  const url = await providerService.getDocFile(req.user, req.params.providerId, req.params.docId);
  res.redirect(302, url);
};

export const changeDocStatus = async (req, res) => {
  const provider = await providerService.changeDocStatus(req.user, req.params.providerId, req.body);
  res.status(200).json({ status: 'success', data: { provider } });
};
