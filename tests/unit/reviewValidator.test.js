import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewStatus } from '@prisma/client';
import {
  reviewIdParams,
  listReviewsQuery,
  createReviewSchema,
  updateReviewSchema,
  reviewStatusSchema,
} from '../../src/validations/reviewValidator.js';

const validUuid = '11111111-1111-4111-8111-111111111111';
const firstMessage = (result) => result.error.issues[0].message;

describe('reviewValidator', () => {
  describe('createReviewSchema', () => {
    it('coerces a numeric string rating and trims the comment', () => {
      assert.deepEqual(createReviewSchema.parse({ rating: '4', comment: '  Great work ' }), {
        rating: 4,
        comment: 'Great work',
      });
      assert.deepEqual(createReviewSchema.parse({ rating: 5 }), { rating: 5 });
    });

    it('rejects out-of-range, fractional, missing and non-numeric ratings with clear messages', () => {
      const cases = [
        [0, 'Rating must be between 1 and 5'],
        [6, 'Rating must be between 1 and 5'],
        [4.5, 'Rating must be a whole number'],
        [undefined, 'Rating must be a number'],
        ['great', 'Rating must be a number'],
      ];
      for (const [rating, message] of cases) {
        const result = createReviewSchema.safeParse({ rating });
        assert.equal(result.success, false, `rating ${rating} should be rejected`);
        assert.equal(firstMessage(result), message);
      }
    });

    it('limits the comment to 2000 characters', () => {
      const parse = (length) =>
        createReviewSchema.safeParse({ rating: 5, comment: 'x'.repeat(length) });
      assert.equal(parse(2000).success, true);
      assert.equal(firstMessage(parse(2001)), 'Comment must be at most 2000 characters');
    });
  });

  describe('updateReviewSchema', () => {
    it('accepts either field and rejects an empty update', () => {
      assert.deepEqual(updateReviewSchema.parse({ rating: 2 }), { rating: 2 });
      assert.deepEqual(updateReviewSchema.parse({ comment: 'Edited' }), { comment: 'Edited' });

      const empty = updateReviewSchema.safeParse({});
      assert.equal(empty.success, false);
      assert.equal(firstMessage(empty), 'Provide at least one field to update');
    });

    it('does not let a client change the status through an edit', () => {
      const status = ReviewStatus.PUBLISHED;
      assert.equal(updateReviewSchema.safeParse({ status }).success, false);
      assert.deepEqual(updateReviewSchema.parse({ rating: 3, status }), { rating: 3 });
    });
  });

  describe('listReviewsQuery', () => {
    it('applies pagination defaults and accepts a UUID or `me` as providerId', () => {
      assert.deepEqual(listReviewsQuery.parse({}), { page: 1, limit: 20 });
      assert.equal(listReviewsQuery.parse({ providerId: validUuid }).providerId, validUuid);
      assert.equal(listReviewsQuery.parse({ providerId: 'me' }).providerId, 'me');
    });

    it('rejects an invalid providerId or status', () => {
      const badId = listReviewsQuery.safeParse({ providerId: 'someone' });
      assert.equal(badId.success, false);
      assert.equal(firstMessage(badId), 'providerId must be a valid id');
      assert.equal(listReviewsQuery.safeParse({ status: 'HIDDEN' }).success, false);
    });
  });

  it('validates the review id and the status enum', () => {
    assert.equal(reviewIdParams.safeParse({ reviewId: validUuid }).success, true);
    assert.equal(reviewIdParams.safeParse({ reviewId: 'bad' }).success, false);
    assert.equal(reviewStatusSchema.safeParse({ status: ReviewStatus.UNPUBLISHED }).success, true);
    assert.equal(reviewStatusSchema.safeParse({ status: 'DELETED' }).success, false);
  });
});
