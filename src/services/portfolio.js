import { ContractStatus } from '@prisma/client';
import * as portfolioRepo from '../repositories/portfolio.js';
import * as contractRepo from '../repositories/contracts.js';
import * as providerRepo from '../repositories/providers.js';
import { canViewProvider } from '../policies/providers.js';
import { isPortfolioOwner } from '../policies/portfolio.js';
import { STORAGE, UPLOADS } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { saveFiles, deleteFile, deleteFiles, publicUrl } from '../utils/storage.js';
import logger from '../utils/logger.js';

const portfolioLogger = logger.child({ layer: 'service', module: 'portfolio' });

const IMAGE_LIMIT_MESSAGE = `A portfolio item can have at most ${UPLOADS.MAX_PORTFOLIO_IMAGES} images`;

// Formatting
// Images are stored as object keys; responses expose a public URL computed at read time.
export const formatPortfolioItem = (item) => ({
  pid: item.pid,
  contract_id: item.contractPortfolio?.contract_id ?? null,
  title: item.title,
  description: item.description ?? null,
  images: item.images.map(({ id, image_url }) => ({ id, url: publicUrl(image_url) })),
});

const saveImages = (files) =>
  saveFiles(files, {
    folder: STORAGE.FOLDERS.PORTFOLIO,
    visibility: STORAGE.VISIBILITY.PUBLIC,
  });

// Loads an item the viewer owns; anyone else gets the same 404 as a missing item
const loadOwnItem = async (viewer, pid) => {
  const item = await portfolioRepo.findWithOwner(pid);
  if (!item || !isPortfolioOwner(viewer, item)) {
    throw new NotFoundError('Portfolio item');
  }
  return item;
};

// Queries
export const listPortfolio = async (viewer, providerId) => {
  const provider = await providerRepo.findProfileById(providerId);
  if (!provider || !canViewProvider(viewer, provider)) {
    throw new NotFoundError('Provider');
  }

  const items = await portfolioRepo.listForProvider(providerId);
  return items.map(formatPortfolioItem);
};

// Mutations
export const createItem = async (viewer, { contract_id, title, description }, files = []) => {
  if (files.length > UPLOADS.MAX_PORTFOLIO_IMAGES) {
    throw new AppError(IMAGE_LIMIT_MESSAGE, 400);
  }

  const contract = await contractRepo.findForProvider(contract_id, viewer.u_id);
  if (!contract) throw new NotFoundError('Contract');

  if (contract.status !== ContractStatus.COMPLETED) {
    portfolioLogger.warn(
      { providerId: viewer.u_id, contractId: contract_id, status: contract.status },
      'Portfolio item blocked: contract is not completed'
    );
    throw new AppError('Portfolio items can only be created from completed contracts', 409);
  }
  if (contract.contractPortfolio) {
    portfolioLogger.warn(
      { providerId: viewer.u_id, contractId: contract_id, pid: contract.contractPortfolio.pid },
      'Portfolio item blocked: contract already has one'
    );
    throw new AppError('This contract already has a portfolio item', 409);
  }

  const keys = await saveImages(files);
  let item;
  try {
    item = await portfolioRepo.create({ contract_id, title, description, imageUrls: keys });
  } catch (err) {
    await deleteFiles(keys, STORAGE.VISIBILITY.PUBLIC);
    throw err;
  }

  portfolioLogger.info(
    { providerId: viewer.u_id, contractId: contract_id, pid: item.pid, images: keys.length },
    'Portfolio item created'
  );
  return formatPortfolioItem(item);
};

export const updateItem = async (viewer, pid, body) => {
  await loadOwnItem(viewer, pid);
  const updated = await portfolioRepo.update(pid, body);

  portfolioLogger.info(
    { providerId: viewer.u_id, pid, fields: Object.keys(body) },
    'Portfolio item updated'
  );
  return formatPortfolioItem(updated);
};

export const deleteItem = async (viewer, pid) => {
  const item = await loadOwnItem(viewer, pid);

  await portfolioRepo.remove(pid);
  await deleteFiles(
    item.images.map(({ image_url }) => image_url),
    STORAGE.VISIBILITY.PUBLIC
  );

  portfolioLogger.info({ providerId: viewer.u_id, pid }, 'Portfolio item deleted');
};

// Images
export const addImages = async (viewer, pid, files = []) => {
  if (files.length === 0) {
    throw new AppError('Upload at least one image', 400);
  }

  await loadOwnItem(viewer, pid);

  const existing = await portfolioRepo.countImages(pid);
  if (existing + files.length > UPLOADS.MAX_PORTFOLIO_IMAGES) {
    portfolioLogger.warn(
      { providerId: viewer.u_id, pid, existing, adding: files.length },
      'Portfolio image upload blocked: image limit reached'
    );
    throw new AppError(IMAGE_LIMIT_MESSAGE, 409);
  }

  const keys = await saveImages(files);
  try {
    await portfolioRepo.addImages(pid, keys);
  } catch (err) {
    await deleteFiles(keys, STORAGE.VISIBILITY.PUBLIC);
    throw err;
  }

  portfolioLogger.info(
    { providerId: viewer.u_id, pid, count: keys.length },
    'Portfolio images added'
  );
  return formatPortfolioItem(await portfolioRepo.findWithOwner(pid));
};

export const deleteImage = async (viewer, pid, imageId) => {
  await loadOwnItem(viewer, pid);

  const image = await portfolioRepo.findImage(imageId);
  if (!image || image.pid !== pid) throw new NotFoundError('Image');

  await portfolioRepo.deleteImage(imageId);
  await deleteFile(image.image_url, STORAGE.VISIBILITY.PUBLIC);

  portfolioLogger.info({ providerId: viewer.u_id, pid, imageId }, 'Portfolio image deleted');
};
