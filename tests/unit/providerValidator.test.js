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
  portfolioParams,
  portfolioImageParams,
  createPortfolioSchema,
  updatePortfolioSchema,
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

    it('rejects bad sort, bad trade, and out-of-range numbers with custom messages', () => {
      assert.equal(searchProvidersQuery.safeParse({ sort: 'price' }).success, false);
      const badTrade = searchProvidersQuery.safeParse({ trade: 'ROOFING' });
      assert.equal(badTrade.success, false);
      assert.match(badTrade.error.issues[0].message, /^trade must be one of: /);

      const badRating = searchProvidersQuery.safeParse({ minRating: '6' });
      assert.equal(badRating.success, false);
      assert.equal(badRating.error.issues[0].message, 'minRating must be between 0 and 5');

      const badRate = searchProvidersQuery.safeParse({ maxHourlyRate: '0' });
      assert.equal(badRate.success, false);
      assert.equal(badRate.error.issues[0].message, 'maxHourlyRate must be greater than 0');

      const tooHighRate = searchProvidersQuery.safeParse({ maxHourlyRate: '10001' });
      assert.equal(tooHighRate.success, false);
      assert.equal(tooHighRate.error.issues[0].message, 'maxHourlyRate must be at most 10,000 EGP');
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

  describe('portfolio schemas', () => {
    const uuid = '11111111-1111-4111-8111-111111111111';

    it('requires contract_id and title, trims text, and keeps description optional', () => {
      assert.deepEqual(createPortfolioSchema.parse({ contract_id: uuid, title: '  Kitchen ' }), {
        contract_id: uuid,
        title: 'Kitchen',
      });

      const noTitle = createPortfolioSchema.safeParse({ contract_id: uuid, title: '  ' });
      assert.equal(noTitle.error.issues[0].message, 'Title is required');
      const badContract = createPortfolioSchema.safeParse({ contract_id: 'x', title: 'Kitchen' });
      assert.equal(badContract.error.issues[0].message, 'contract_id must be a valid id');
    });

    it('enforces title <= 150 and description <= 2000 characters', () => {
      const isValid = (fields) =>
        createPortfolioSchema.safeParse({ contract_id: uuid, title: 'Kitchen', ...fields }).success;
      assert.equal(isValid({ title: 'x'.repeat(150), description: 'x'.repeat(2000) }), true);
      assert.equal(isValid({ title: 'x'.repeat(151) }), false);
      assert.equal(isValid({ description: 'x'.repeat(2001) }), false);
    });

    it('updates title and/or description only, and rejects an empty update', () => {
      assert.deepEqual(updatePortfolioSchema.parse({ description: 'New' }), { description: 'New' });
      assert.deepEqual(updatePortfolioSchema.parse({ title: 'New', contract_id: uuid }), {
        title: 'New',
      });

      for (const body of [{}, { contract_id: uuid }]) {
        const empty = updatePortfolioSchema.safeParse(body);
        assert.equal(empty.success, false);
        assert.equal(empty.error.issues[0].message, 'Provide at least one field to update');
      }
    });

    it('validates the item and image ids', () => {
      assert.equal(portfolioParams.safeParse({ pid: uuid }).success, true);
      assert.equal(portfolioParams.safeParse({ pid: 'bad' }).success, false);
      assert.equal(portfolioImageParams.safeParse({ pid: uuid, imageId: uuid }).success, true);
      assert.equal(portfolioImageParams.safeParse({ pid: uuid, imageId: 'bad' }).success, false);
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
