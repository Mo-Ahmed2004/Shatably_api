import { ROLES } from '../utils/constants.js';

// Ownership: an item belongs to the provider of the contract it was created from
export const isPortfolioOwner = (viewer, item) =>
  viewer?.role === ROLES.PROVIDER &&
  item?.contractPortfolio?.contract?.application?.provider_id === viewer.u_id;
