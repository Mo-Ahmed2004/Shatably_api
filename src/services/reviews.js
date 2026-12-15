import { ContractStatus, NotificationType } from '@prisma/client';
import * as reviewRepo from '../repositories/reviews.js';
import * as contractRepo from '../repositories/contracts.js';
import * as providerRepo from '../repositories/providers.js';
import { runInTransaction } from '../repositories/transaction.js';
import { notify } from './notifications.js';
import { relationToContract, canViewContract } from '../policies/contracts.js';
import {
  relationToReview,
  canViewReview,
  reviewScopeFor,
  reviewPermissions,
} from '../policies/reviews.js';
import { assertTransition } from '../policies/transitions.js';
import { ACTORS } from '../utils/constants.js';
import { AppError, NotFoundError } from '../utils/customError.js';
import { pageMeta } from '../utils/pagination.js';
import logger from '../utils/logger.js';

const reviewLogger = logger.child({ layer: 'service', module: 'reviews' });

// Formatting
// Reviews are public, so the author is shown as first name + last initial only
const authorName = (user) =>
  [user?.fname, user?.lname && `${user.lname.charAt(0)}.`].filter(Boolean).join(' ');

export const formatReview = (viewer, review) => {
  const { application } = review.contract;
  const { jobPost } = application;

  return {
    r_id: review.r_id,
    contract_id: review.contract.c_id,
    provider_id: application.provider_id,
    rating: review.rating,
    comment: review.comment ?? null,
    status: review.status,
    created_at: review.created_at,
    author: { name: authorName(jobPost.client?.user) },
    post: { post_id: jobPost.post_id, title: jobPost.title },
    permissions: reviewPermissions(viewer, review),
  };
};

// Rating: the only place that writes providers.avg_rating (published reviews only, null when none)
export const recomputeProviderRating = async (providerId, tx) => {
  const { _avg } = await reviewRepo.averageRatingForProvider(providerId, tx);
  const avgRating = _avg.rating === null ? null : Number(_avg.rating.toFixed(2));
  await providerRepo.updateAvgRating(providerId, avgRating, tx);

  reviewLogger.debug({ providerId, avgRating }, 'Provider rating recomputed');
  return avgRating;
};

// Queries
export const listReviews = async (viewer, { providerId, ...query }) => {
  const { items, total } = await reviewRepo.list({
    ...query,
    providerId: providerId === 'me' ? viewer.u_id : providerId,
    ...reviewScopeFor(viewer),
  });

  return {
    items: items.map((item) => formatReview(viewer, item)),
    meta: pageMeta(query, total),
  };
};

// Mutations
export const createReview = async (viewer, contractId, { rating, comment }) => {
  const contract = await contractRepo.findDetails(contractId);
  if (!contract || !canViewContract(viewer, contract)) {
    throw new NotFoundError('Contract');
  }

  if (relationToContract(viewer, contract) !== ACTORS.CLIENT) {
    reviewLogger.warn(
      { userId: viewer.u_id, contractId },
      'Review blocked: viewer is not the contract client'
    );
    throw new AppError('Only the client of this contract can review it', 403);
  }
  if (contract.status !== ContractStatus.COMPLETED) {
    reviewLogger.warn(
      { clientId: viewer.u_id, contractId, status: contract.status },
      'Review blocked: contract is not completed'
    );
    throw new AppError('You can review a contract only after it is completed', 409);
  }
  if (contract.review) {
    reviewLogger.warn(
      { clientId: viewer.u_id, contractId, reviewId: contract.review.r_id },
      'Review blocked: contract already reviewed'
    );
    throw new AppError('This contract has already been reviewed', 409);
  }

  const { provider_id: providerId, jobPost } = contract.application;

  const review = await runInTransaction(async (tx) => {
    const created = await reviewRepo.create({ contract_id: contractId, rating, comment }, tx);
    await recomputeProviderRating(providerId, tx);
    await notify(
      {
        recipientId: providerId,
        type: NotificationType.NEW_REVIEW,
        message: `You received a ${rating}-star review for '${jobPost.title}'`,
        link: '/providers/me',
      },
      tx
    );
    return created;
  });

  reviewLogger.info(
    { clientId: viewer.u_id, contractId, reviewId: review.r_id, rating },
    'Review created'
  );
  return formatReview(viewer, review);
};

export const updateReview = async (viewer, reviewId, body) => {
  const review = await reviewRepo.findById(reviewId);
  if (!review || !canViewReview(viewer, review)) {
    throw new NotFoundError('Review');
  }

  if (relationToReview(viewer, review) !== ACTORS.AUTHOR) {
    reviewLogger.warn({ userId: viewer.u_id, reviewId }, 'Review edit blocked: not the author');
    throw new AppError('You can only edit your own review', 403);
  }

  const updated = await runInTransaction(async (tx) => {
    const saved = await reviewRepo.update(reviewId, body, tx);
    await recomputeProviderRating(review.contract.application.provider_id, tx);
    return saved;
  });

  reviewLogger.info(
    { clientId: viewer.u_id, reviewId, fields: Object.keys(body) },
    'Review updated'
  );
  return formatReview(viewer, updated);
};

// Status transitions
export const changeReviewStatus = async (viewer, reviewId, { status, reason }) => {
  const review = await reviewRepo.findById(reviewId);
  if (!review) throw new NotFoundError('Review');

  const from = review.status;
  assertTransition('review', from, status, ACTORS.ADMIN);

  await runInTransaction(async (tx) => {
    const { count } = await reviewRepo.updateStatusGuarded(reviewId, from, status, tx);
    if (count === 0) {
      reviewLogger.warn(
        { adminId: viewer.u_id, reviewId, from, to: status },
        'Concurrent review status change detected'
      );
      throw new AppError('Review status was changed by someone else, reload and try again', 409);
    }
    await recomputeProviderRating(review.contract.application.provider_id, tx);
  });

  reviewLogger.info(
    { adminId: viewer.u_id, reviewId, from, to: status, reason },
    'Review status changed'
  );
  return formatReview(viewer, { ...review, status });
};
