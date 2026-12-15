import * as reviewService from '../services/reviews.js';

// Create (nested under /contracts/:contractId/review)
export const createReview = async (req, res) => {
  const review = await reviewService.createReview(req.user, req.params.contractId, req.body);
  res.status(201).json({ status: 'success', data: { review } });
};

// List & edit
export const listReviews = async (req, res) => {
  const data = await reviewService.listReviews(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

export const updateReview = async (req, res) => {
  const review = await reviewService.updateReview(req.user, req.params.reviewId, req.body);
  res.status(200).json({ status: 'success', data: { review } });
};

// Status transitions
export const changeReviewStatus = async (req, res) => {
  const review = await reviewService.changeReviewStatus(req.user, req.params.reviewId, req.body);
  res.status(200).json({ status: 'success', data: { review } });
};
