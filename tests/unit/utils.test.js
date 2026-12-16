import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toPage, pageMeta } from '../../src/utils/pagination.js';
import { pick } from '../../src/utils/object.js';
import { milestonesSumToBid, milestonesDueAfterStart } from '../../src/utils/milestones.js';
import { feeAmount, totalAmount, formatMoney } from '../../src/utils/money.js';
import { createdBetween } from '../../src/utils/dateRange.js';
import { toCsv } from '../../src/utils/csv.js';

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

  describe('createdBetween', () => {
    const from = new Date('2026-11-01');
    const to = new Date('2026-11-30');

    it('builds a created_at filter from whichever dates are given', () => {
      assert.deepEqual(createdBetween(from, to), { created_at: { gte: from, lte: to } });
      assert.deepEqual(createdBetween(from, undefined), { created_at: { gte: from } });
      assert.deepEqual(createdBetween(null, to), { created_at: { lte: to } });
      assert.deepEqual(createdBetween(undefined, null), {});
    });
  });

  describe('toCsv', () => {
    // Every file starts with a byte order mark; the rest is what these tests check
    const csv = (columns, rows) => {
      const text = toCsv(columns, rows);
      assert.equal(text.charAt(0), '\uFEFF');
      return text.slice(1);
    };

    it('writes a header and one line per row, in column order', () => {
      const date = new Date('2026-11-12T10:00:00Z');
      const rows = [{ b: 2, a: 1, ignored: 'x' }, { a: 'حمام', b: date }];
      assert.equal(csv(['a', 'b'], rows), 'a,b\r\n1,2\r\nحمام,2026-11-12T10:00:00.000Z\r\n');
      assert.equal(csv(['a', 'b'], []), 'a,b\r\n');
    });

    it('quotes commas, quotes and line breaks, and leaves null and undefined empty', () => {
      const rows = [{ a: 'Kitchen, full', b: 'the "big" one' }, { a: 'two\nlines', b: null }, {}];
      assert.equal(
        csv(['a', 'b'], rows),
        'a,b\r\n"Kitchen, full","the ""big"" one"\r\n"two\nlines",\r\n,\r\n'
      );
    });

    it('stops user text from running as a spreadsheet formula, but keeps numbers and phones', () => {
      const cell = (value) => csv(['a'], [{ a: value }]).split('\r\n')[1];
      assert.equal(cell('=1+1'), "'=1+1");
      assert.equal(cell('@SUM(A1)'), "'@SUM(A1)");
      assert.equal(cell('-cmd'), "'-cmd");
      assert.equal(cell('=HYPERLINK("x","y")'), '"\'=HYPERLINK(""x"",""y"")"');
      assert.equal(cell('+201012345678'), '+201012345678');
      assert.equal(cell('-12.50'), '-12.50');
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
  describe('milestones', () => {
    it('milestonesSumToBid accepts numbers and Decimal-like strings within half a cent', () => {
      assert.equal(milestonesSumToBid([{ amount: 1000 }, { amount: '500.00' }], 1500), true);
      assert.equal(milestonesSumToBid([{ amount: 0.1 }, { amount: 0.2 }], '0.30'), true);
      assert.equal(milestonesSumToBid([{ amount: 1000 }], 1000.01), false);
    });

    it('milestonesDueAfterStart allows the same day and rejects earlier dates', () => {
      const start = new Date('2027-01-10');
      assert.equal(milestonesDueAfterStart([{ due_date: '2027-01-10' }, { due_date: new Date('2027-02-01') }], start), true);
      assert.equal(milestonesDueAfterStart([{ due_date: '2027-01-09' }], start), false);
    });
  });

  describe('money', () => {
    it('computes feeAmount and totalAmount accurately with Prisma.Decimal', () => {
      assert.equal(formatMoney(feeAmount(4000, 10)), '400.00');
      assert.equal(formatMoney(totalAmount(4000, 10)), '4400.00');
    });

    it('rounds fractional percentages to 2 decimal places without float drift', () => {
      assert.equal(formatMoney(feeAmount('333.33', 7.5)), '25.00');
      assert.equal(formatMoney(totalAmount('333.33', 7.5)), '358.33');
      assert.equal(formatMoney(feeAmount('100.00', 0)), '0.00');
    });
  });
});
