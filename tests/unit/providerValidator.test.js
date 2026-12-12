import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderDocStatus, trade_types } from '@prisma/client';
import {
  providerIdParams,
  providerDocParams,
  myDocParams,
  searchProvidersQuery,
  updateProviderSchema,
  docStatusSchema,
} from '../../src/validations/providerValidator.js';

describe('providerValidator', () => {
  describe('searchProvidersQuery', () => {
    it('coerces minRating and maxHourlyRate and accepts valid filters', () => {
      const parsed = searchProvidersQuery.parse({
        page: '2',
        limit: '15',
        q: '  plumb ',
        trade: trade_types.PLUMBING,
        city: 'Cairo',
        type: 'worker',
        minRating: '4.5',
        maxHourlyRate: '250',
        doc_status: ProviderDocStatus.PENDING,
        sort: 'rating',
      });

      assert.equal(parsed.page, 2);
      assert.equal(parsed.limit, 15);
      assert.equal(parsed.q, 'plumb');
      assert.equal(parsed.minRating, 4.5);
      assert.equal(parsed.maxHourlyRate, 250);
      assert.equal(parsed.sort, 'rating');
    });

    it('rejects bad sort, bad trade, and out-of-range numbers', () => {
      assert.equal(searchProvidersQuery.safeParse({ sort: 'price' }).success, false);
      assert.equal(searchProvidersQuery.safeParse({ trade: 'ROOFING' }).success, false);
      assert.equal(searchProvidersQuery.safeParse({ minRating: '6' }).success, false);
      assert.equal(searchProvidersQuery.safeParse({ maxHourlyRate: '0' }).success, false);
    });
  });

  describe('updateProviderSchema', () => {
    it('rejects empty body and unknown fields', () => {
      const empty = updateProviderSchema.safeParse({});
      assert.equal(empty.success, false);
      assert.ok(empty.error.issues.some((i) => /at least one field/i.test(i.message)));

      const strictFail = updateProviderSchema.safeParse({
        description: 'Updated bio',
        doc_status: 'APPROVED',
      });
      assert.equal(strictFail.success, false);
    });

    it('rejects duplicate trades', () => {
      const res = updateProviderSchema.safeParse({
        trades: [trade_types.ELECTRICAL, trade_types.ELECTRICAL],
      });
      assert.equal(res.success, false);
      assert.ok(res.error.issues.some((i) => /duplicates/i.test(i.message)));
    });

    it('rejects found_at in the future and accepts past date', () => {
      const future = updateProviderSchema.safeParse({ found_at: '2099-01-01' });
      assert.equal(future.success, false);
      assert.ok(future.error.issues.some((i) => /future/i.test(i.message)));

      const past = updateProviderSchema.safeParse({ found_at: '2018-06-15' });
      assert.equal(past.success, true);
      assert.ok(past.data.found_at instanceof Date);
    });

    it('accepts valid partial updates for worker and company fields', () => {
      const workerUpdate = updateProviderSchema.safeParse({
        hourly_rate: '180',
        availability: 'Weekends',
      });
      assert.equal(workerUpdate.success, true);
      assert.equal(workerUpdate.data.hourly_rate, 180);

      const companyUpdate = updateProviderSchema.safeParse({
        name: 'BuildCo',
        rep_title: 'CEO',
      });
      assert.equal(companyUpdate.success, true);
    });
  });

  describe('params & docStatusSchema', () => {
    it('validates UUID params and doc status', () => {
      const uuid1 = '11111111-1111-4111-8111-111111111111';
      const uuid2 = '22222222-2222-4222-8222-222222222222';
      assert.equal(providerIdParams.safeParse({ providerId: uuid1 }).success, true);
      assert.equal(providerIdParams.safeParse({ providerId: 'bad' }).success, false);
      assert.equal(providerDocParams.safeParse({ providerId: uuid1, docId: uuid2 }).success, true);
      assert.equal(myDocParams.safeParse({ docId: uuid2 }).success, true);
      assert.equal(docStatusSchema.safeParse({ status: ProviderDocStatus.APPROVED }).success, true);
      assert.equal(docStatusSchema.safeParse({ status: 'INVALID' }).success, false);
    });
  });
  it('accepts an optional forPost UUID on searchProvidersQuery (invite screen)', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    assert.equal(searchProvidersQuery.safeParse({ forPost: id }).data.forPost, id);
    const bad = searchProvidersQuery.safeParse({ forPost: 'post-1' });
    assert.equal(bad.success, false);
    assert.equal(bad.error.issues[0].message, 'forPost must be a valid id');
  });
});
