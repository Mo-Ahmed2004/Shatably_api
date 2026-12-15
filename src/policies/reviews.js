import { ContractStatus, ReviewStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../utils/constants.js';
import { relationToContract } from './contracts.js';
import { allowedNextStatuses } from './transitions.js';

// Relationship: the contract's client wrote the review, its provider is the one reviewed
const REVIEW_RELATIONS = Object.freeze({
  [ACTORS.ADMIN]: ACTORS.ADMIN,
  [ACTORS.CLIENT]: ACTORS.AUTHOR,
  [ACTORS.PROVIDER]: ACTORS.SUBJECT,
  [ACTORS.NONE]: ACTORS.PUBLIC,
});

export const relationToReview = (viewer, review) =>
  REVIEW_RELATIONS[relationToContract(viewer, review?.contract)];

// Visibility & list scope
export const canViewReview = (viewer, review) => {
  if (review?.status === ReviewStatus.PUBLISHED) return true;
  const rel = relationToReview(viewer, review);
  return rel === ACTORS.ADMIN || rel === ACTORS.AUTHOR;
};

// Spread after the query filters, so a non-admin can never ask for UNPUBLISHED reviews
export const reviewScopeFor = (viewer) =>
  viewer?.role === ROLES.ADMIN ? {} : { status: ReviewStatus.PUBLISHED };

// Permissions
export const reviewPermissions = (viewer, review) => {
  const rel = relationToReview(viewer, review);
  return {
    canEdit: rel === ACTORS.AUTHOR,
    allowedStatuses: allowedNextStatuses('review', review?.status, rel),
  };
};

export const canReviewContract = (viewer, contract, { existingReview } = {}) =>
  relationToContract(viewer, contract) === ACTORS.CLIENT &&
  contract.status === ContractStatus.COMPLETED &&
  !existingReview;
