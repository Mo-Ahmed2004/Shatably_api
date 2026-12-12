import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UserStatus } from '@prisma/client';
import {
  uuidParams,
  paginationQuery,
  statusBody,
  positiveMoney,
  dateField,
  sortField,
  userProfileFields,
} from '../../src/validations/common.js';
import { z } from 'zod';

const VALID_UUID = '3f2b8c1e-6a4d-4c3b-9e2f-1a2b3c4d5e6f';

describe('validations/common', () => {
  describe('uuidParams', () => {
    const schema = uuidParams('postId', 'appId');

    it('accepts valid UUIDs', () => {
      const result = schema.safeParse({ postId: VALID_UUID, appId: VALID_UUID });
      assert.equal(result.success, true);
    });

    it("rejects non-UUIDs with '<name> must be a valid id'", () => {
      const result = schema.safeParse({ postId: 'abc', appId: VALID_UUID });
      assert.equal(result.success, false);
      assert.equal(result.error.issues[0].path[0], 'postId');
      assert.equal(result.error.issues[0].message, 'postId must be a valid id');
    });
  });

  describe('paginationQuery', () => {
    it('defaults to { page: 1, limit: 20 }', () => {
      assert.deepEqual(paginationQuery.parse({}), { page: 1, limit: 20 });
    });

    it('coerces strings', () => {
      assert.deepEqual(paginationQuery.parse({ page: '3', limit: '50' }), { page: 3, limit: 50 });
    });

    it('caps limit at 100 and rejects page < 1', () => {
      const tooBig = paginationQuery.safeParse({ limit: '101' });
      assert.equal(tooBig.success, false);
      assert.equal(tooBig.error.issues[0].message, 'limit must be at most 100');

      const pageZero = paginationQuery.safeParse({ page: '0' });
      assert.equal(pageZero.success, false);
      assert.equal(pageZero.error.issues[0].message, 'page must be at least 1');
    });
  });

  describe('statusBody', () => {
    const schema = statusBody(UserStatus);

    it('accepts only enum values', () => {
      assert.equal(schema.safeParse({ status: 'SUSPENDED' }).success, true);
      const bad = schema.safeParse({ status: 'DELETED' });
      assert.equal(bad.success, false);
      assert.match(bad.error.issues[0].message, /^status must be one of: /);
      assert.match(bad.error.issues[0].message, /ACTIVE/);
    });

    it('trims reason and caps it at 500 characters', () => {
      assert.equal(schema.parse({ status: 'BANNED', reason: '  spam  ' }).reason, 'spam');
      const tooLong = schema.safeParse({ status: 'BANNED', reason: 'x'.repeat(501) });
      assert.equal(tooLong.success, false);
      assert.equal(tooLong.error.issues[0].message, 'Reason must be at most 500 characters');
    });
  });

  describe('positiveMoney & dateField', () => {
    it('positiveMoney coerces strings and rejects <= 0', () => {
      const bid = positiveMoney('Bid');
      assert.equal(bid.parse('1500.50'), 1500.5);
      const zero = bid.safeParse('0');
      assert.equal(zero.success, false);
      assert.equal(zero.error.issues[0].message, 'Bid must be greater than 0');
    });

    it('dateField coerces strings and rejects invalid dates', () => {
      const start = dateField('Start date');
      assert.ok(start.parse('2027-01-15') instanceof Date);
      const bad = start.safeParse('not-a-date');
      assert.equal(bad.success, false);
      assert.equal(bad.error.issues[0].message, 'Start date must be a valid date');
    });
  });

  describe('sortField', () => {
    it('is optional and restricted to the given values', () => {
      const sort = sortField(['newest', 'budget_high']);
      assert.equal(sort.parse(undefined), undefined);
      assert.equal(sort.parse('newest'), 'newest');
      const bad = sort.safeParse('oldest');
      assert.equal(bad.success, false);
      assert.equal(bad.error.issues[0].message, 'sort must be one of: newest, budget_high');
    });
  });

  describe('userProfileFields', () => {
    it('can be reused with .partial() for profile edits', () => {
      const edit = z.object(userProfileFields).partial();
      assert.deepEqual(edit.parse({ city: '  Giza ' }), { city: 'Giza' });
      assert.equal(edit.safeParse({ email: 'nope' }).success, false);
    });
  });
});
