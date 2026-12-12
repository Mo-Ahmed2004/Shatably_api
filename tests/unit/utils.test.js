import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toPage, pageMeta } from '../../src/utils/pagination.js';
import { pick } from '../../src/utils/object.js';

describe('shared utils', () => {
  describe('pagination', () => {
    it('toPage converts page/limit to skip/take', () => {
      assert.deepEqual(toPage({ page: 1, limit: 20 }), { skip: 0, take: 20 });
      assert.deepEqual(toPage({ page: 3, limit: 10 }), { skip: 20, take: 10 });
    });

    it('pageMeta rounds pages up', () => {
      assert.deepEqual(pageMeta({ page: 1, limit: 20 }, 41), { page: 1, limit: 20, total: 41, pages: 3 });
      assert.deepEqual(pageMeta({ page: 2, limit: 20 }, 40), { page: 2, limit: 20, total: 40, pages: 2 });
    });

    it('pageMeta handles total = 0', () => {
      assert.deepEqual(pageMeta({ page: 1, limit: 20 }, 0), { page: 1, limit: 20, total: 0, pages: 0 });
    });
  });

  describe('pick', () => {
    it('keeps only listed keys that are defined', () => {
      const obj = { a: 1, b: undefined, c: null, d: 'x' };
      assert.deepEqual(pick(obj, ['a', 'b', 'c', 'z']), { a: 1, c: null });
    });

    it('returns a new object', () => {
      const obj = { a: 1 };
      const picked = pick(obj, ['a']);
      assert.notEqual(picked, obj);
    });
  });
});
