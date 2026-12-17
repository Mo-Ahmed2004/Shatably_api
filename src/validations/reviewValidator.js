import { z } from 'zod';
import { ReviewStatus } from '@prisma/client';
import {
  uuidParams,
  paginationQuery,
  optionalText,
  statusBody,
  parseNumberInput,
} from './common.js';

// Fields
const RATING_RANGE_MESSAGE = 'Rating must be between 1 and 5';
const ratingField = z.preprocess(
  parseNumberInput(false),
  z
    .number({
      error: (issue) =>
        issue.input === undefined ? 'Rating is required' : 'Rating must be a number',
    })
    .int('Rating must be a whole number')
    .min(1, RATING_RANGE_MESSAGE)
    .max(5, RATING_RANGE_MESSAGE)
);

// Params & queries
export const reviewIdParams = uuidParams('reviewId');

export const listReviewsQuery = paginationQuery.extend({
  // `me` = the authenticated provider's own reviews
  providerId: z.literal('me').or(z.uuid('providerId must be a valid id')).optional(),
  // honoured for admins only (see reviewScopeFor)
  status: z
    .enum(Object.values(ReviewStatus), {
      error: `status must be one of: ${Object.values(ReviewStatus).join(', ')}`,
    })
    .optional(),
});

// Create & update
export const createReviewSchema = z.object({
  rating: ratingField,
  comment: optionalText('Comment', 2000),
});

export const updateReviewSchema = createReviewSchema
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

// Status
export const reviewStatusSchema = statusBody(ReviewStatus);
