import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JobPostStatus, trade_types } from '@prisma/client';
import {
  postIdParams,
  postPhotoParams,
  listPostsQuery,
  createPostSchema,
  updatePostSchema,
  postStatusSchema,
} from '../../src/validations/postValidator.js';

const messagesOf = (result) => result.error.issues.map((i) => i.message);

const validPost = {
  title: '  Renovate kitchen  ',
  property_type: 'Apartment',
  location: 'Nasr City, Cairo',
  budget: '15000',
  trades: [{ type: trade_types.PLUMBING, count: '2' }],
};

describe('postValidator', () => {
  describe('createPostSchema', () => {
    it('accepts trades as an array and coerces multipart strings', () => {
      const result = createPostSchema.safeParse(validPost);
      assert.equal(result.success, true);
      assert.equal(result.data.title, 'Renovate kitchen');
      assert.equal(result.data.budget, 15000);
      assert.deepEqual(result.data.trades, [{ type: trade_types.PLUMBING, count: 2 }]);
    });

    it('accepts trades as a JSON string (multipart)', () => {
      const result = createPostSchema.safeParse({
        ...validPost,
        trades: JSON.stringify([
          { type: trade_types.PLUMBING, count: 1 },
          { type: trade_types.PAINTING, count: 3 },
        ]),
      });
      assert.equal(result.success, true);
      assert.equal(result.data.trades.length, 2);
      assert.equal(result.data.trades[1].count, 3);
    });

    it('rejects malformed trades JSON with a 400-style message instead of throwing', () => {
      const result = createPostSchema.safeParse({ ...validPost, trades: '[{"type": PLUMBING' });
      assert.equal(result.success, false);
      assert.deepEqual(messagesOf(result), ['Trades must be valid JSON']);
      assert.deepEqual(result.error.issues[0].path, ['trades']);
    });

    it('rejects duplicate trade types, empty trades, and missing trades', () => {
      const dup = createPostSchema.safeParse({
        ...validPost,
        trades: [
          { type: trade_types.PLUMBING, count: 1 },
          { type: trade_types.PLUMBING, count: 2 },
        ],
      });
      assert.equal(dup.success, false);
      assert.ok(messagesOf(dup).includes('Each trade can appear only once'));

      const empty = createPostSchema.safeParse({ ...validPost, trades: '[]' });
      assert.ok(messagesOf(empty).includes('Add at least one trade'));

      const { trades, ...noTrades } = validPost;
      const missing = createPostSchema.safeParse(noTrades);
      assert.ok(messagesOf(missing).includes('Add at least one trade'));
    });

    it('rejects unknown trade types and out-of-range counts', () => {
      const badType = createPostSchema.safeParse({
        ...validPost,
        trades: [{ type: 'ROOFING', count: 1 }],
      });
      assert.equal(badType.success, false);

      const badCount = createPostSchema.safeParse({
        ...validPost,
        trades: [{ type: trade_types.PLUMBING, count: 51 }],
      });
      assert.ok(messagesOf(badCount).includes('Trade count must be at most 50'));
    });

    it('enforces title length 150 and required fields', () => {
      assert.equal(createPostSchema.safeParse({ ...validPost, title: 'a'.repeat(150) }).success, true);

      const tooLong = createPostSchema.safeParse({ ...validPost, title: 'a'.repeat(151) });
      assert.ok(messagesOf(tooLong).includes('Title must be at most 150 characters'));

      const blank = createPostSchema.safeParse({ ...validPost, title: '   ', location: '' });
      assert.ok(messagesOf(blank).includes('Title is required'));
      assert.ok(messagesOf(blank).includes('Location is required'));
    });

    it('enforces budget bounds (500–500,000 EGP) and treats blank optional budget as omitted', () => {
      const low = createPostSchema.safeParse({ ...validPost, budget: '499' });
      assert.equal(low.success, false);
      assert.ok(messagesOf(low).includes('Budget must be at least 500 EGP'));

      const high = createPostSchema.safeParse({ ...validPost, budget: '500001' });
      assert.equal(high.success, false);
      assert.ok(messagesOf(high).includes('Budget must be at most 500,000 EGP'));

      const blank = createPostSchema.safeParse({ ...validPost, budget: '' });
      assert.equal(blank.success, true);
      assert.equal(blank.data.budget, undefined);
    });
  });

  describe('updatePostSchema', () => {
    it('accepts a partial body and rejects an empty one', () => {
      assert.equal(updatePostSchema.safeParse({ title: 'New title' }).success, true);

      const empty = updatePostSchema.safeParse({});
      assert.ok(messagesOf(empty).includes('Provide at least one field to update'));
    });

    it('still validates trades when provided', () => {
      const result = updatePostSchema.safeParse({ trades: 'not json' });
      assert.deepEqual(messagesOf(result), ['Trades must be valid JSON']);
    });
  });

  describe('listPostsQuery', () => {
    it('applies pagination defaults and coerces filters', () => {
      const result = listPostsQuery.safeParse({ minBudget: '100', maxBudget: '500', sort: 'budget_high' });
      assert.equal(result.success, true);
      assert.equal(result.data.page, 1);
      assert.equal(result.data.limit, 20);
      assert.equal(result.data.minBudget, 100);
      assert.equal(result.data.maxBudget, 500);
    });

    it('rejects minBudget greater than maxBudget on the maxBudget field', () => {
      const result = listPostsQuery.safeParse({ minBudget: '900', maxBudget: '100' });
      assert.equal(result.success, false);
      assert.deepEqual(result.error.issues[0].path, ['maxBudget']);
      assert.equal(
        result.error.issues[0].message,
        'maxBudget must be greater than or equal to minBudget'
      );
    });

    it('rejects unknown sort, trade and status values', () => {
      assert.equal(listPostsQuery.safeParse({ sort: 'oldest' }).success, false);
      assert.equal(listPostsQuery.safeParse({ trade: 'ROOFING' }).success, false);
      assert.equal(listPostsQuery.safeParse({ status: 'ARCHIVED' }).success, false);
      assert.equal(listPostsQuery.safeParse({ status: JobPostStatus.BANNED }).success, true);
    });
  });

  describe('params & status', () => {
    it('validates postId and photoId UUIDs', () => {
      const id = '11111111-1111-4111-8111-111111111111';
      assert.equal(postIdParams.safeParse({ postId: id }).success, true);
      assert.equal(postIdParams.safeParse({ postId: 'recommended' }).success, false);
      assert.equal(postPhotoParams.safeParse({ postId: id, photoId: id }).success, true);
      assert.equal(postPhotoParams.safeParse({ postId: id, photoId: 'x' }).success, false);
    });

    it('accepts JobPostStatus values with an optional reason', () => {
      assert.equal(
        postStatusSchema.safeParse({ status: JobPostStatus.BANNED, reason: 'Spam' }).success,
        true
      );
      assert.equal(postStatusSchema.safeParse({ status: 'DELETED' }).success, false);
    });
  });
});
