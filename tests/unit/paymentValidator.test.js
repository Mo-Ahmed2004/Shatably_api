import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PaymentStatus } from '@prisma/client';
import {
  paymentIdParams,
  listPaymentsQuery,
  paymentStatusSchema,
} from '../../src/validations/paymentValidator.js';

const validUuid = '11111111-1111-4111-8111-111111111111';

describe('paymentValidator', () => {
  describe('paymentIdParams', () => {
    it('accepts a valid UUID and rejects invalid IDs', () => {
      assert.equal(paymentIdParams.safeParse({ paymentId: validUuid }).success, true);

      const bad = paymentIdParams.safeParse({ paymentId: 'not-a-uuid' });
      assert.equal(bad.success, false);
      assert.match(bad.error.issues[0].message, /paymentId must be a valid id/i);
    });
  });

  describe('listPaymentsQuery', () => {
    it('applies pagination defaults and accepts valid status and contractId filters', () => {
      const parsed = listPaymentsQuery.parse({});
      assert.deepEqual(parsed, { page: 1, limit: 20 });

      const filtered = listPaymentsQuery.parse({
        page: '2',
        limit: '10',
        status: PaymentStatus.PENDING_VERIFICATION,
        contractId: validUuid,
      });
      assert.deepEqual(filtered, {
        page: 2,
        limit: 10,
        status: PaymentStatus.PENDING_VERIFICATION,
        contractId: validUuid,
      });
    });

    it('rejects invalid status enum and invalid contractId UUID', () => {
      assert.equal(listPaymentsQuery.safeParse({ status: 'UNKNOWN' }).success, false);
      assert.equal(listPaymentsQuery.safeParse({ contractId: 'bad-id' }).success, false);
    });
  });

  describe('paymentStatusSchema', () => {
    it('accepts COMPLETED without a reason and REJECTED with a non-empty reason', () => {
      assert.equal(
        paymentStatusSchema.safeParse({ status: PaymentStatus.COMPLETED }).success,
        true
      );

      const rejected = paymentStatusSchema.parse({
        status: PaymentStatus.REJECTED,
        reason: '  Blurred receipt  ',
      });
      assert.deepEqual(rejected, {
        status: PaymentStatus.REJECTED,
        reason: 'Blurred receipt',
      });
    });

    it('rejects REJECTED when reason is missing or whitespace-only', () => {
      for (const payload of [
        { status: PaymentStatus.REJECTED },
        { status: PaymentStatus.REJECTED, reason: '   ' },
      ]) {
        const res = paymentStatusSchema.safeParse(payload);
        assert.equal(res.success, false);
        assert.equal(res.error.issues[0].path[0], 'reason');
        assert.equal(res.error.issues[0].message, 'A reason is required when rejecting a payment');
      }
    });

    it('rejects unknown status values', () => {
      assert.equal(paymentStatusSchema.safeParse({ status: 'PAID' }).success, false);
    });
  });
});
