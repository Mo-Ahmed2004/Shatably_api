import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ContractStatus, MilestoneStatus } from '@prisma/client';
import {
  contractIdParams,
  milestoneParams,
  listContractsQuery,
  contractStatusSchema,
  milestoneStatusSchema,
} from '../../src/validations/contractValidator.js';

const validUuid = '11111111-1111-4111-8111-111111111111';
const validUuid2 = '22222222-2222-4222-8222-222222222222';

describe('contractValidator', () => {
  describe('contractIdParams & milestoneParams', () => {
    it('accepts valid UUIDs', () => {
      assert.deepEqual(contractIdParams.parse({ contractId: validUuid }), { contractId: validUuid });
      assert.deepEqual(
        milestoneParams.parse({ contractId: validUuid, milestoneId: validUuid2 }),
        { contractId: validUuid, milestoneId: validUuid2 }
      );
    });

    it('rejects malformed UUIDs', () => {
      assert.equal(contractIdParams.safeParse({ contractId: 'not-a-uuid' }).success, false);
      assert.equal(
        milestoneParams.safeParse({ contractId: validUuid, milestoneId: 'bad-id' }).success,
        false
      );
      assert.equal(
        milestoneParams.safeParse({ contractId: 'bad-id', milestoneId: validUuid2 }).success,
        false
      );
    });
  });

  describe('listContractsQuery', () => {
    it('applies pagination defaults and accepts optional status enum', () => {
      assert.deepEqual(listContractsQuery.parse({}), { page: 1, limit: 20 });
      assert.deepEqual(
        listContractsQuery.parse({ page: '2', limit: '10', status: ContractStatus.ACTIVE }),
        { page: 2, limit: 10, status: ContractStatus.ACTIVE }
      );
    });

    it('rejects unknown contract status values', () => {
      const res = listContractsQuery.safeParse({ status: 'OPEN' });
      assert.equal(res.success, false);
    });
  });

  describe('contractStatusSchema & milestoneStatusSchema', () => {
    it('accepts valid ContractStatus and optional reason', () => {
      assert.deepEqual(
        contractStatusSchema.parse({ status: ContractStatus.TERMINATED, reason: '  Mutual cancel  ' }),
        { status: ContractStatus.TERMINATED, reason: 'Mutual cancel' }
      );
      assert.equal(contractStatusSchema.safeParse({ status: 'CANCELLED' }).success, false);
    });

    it('accepts valid MilestoneStatus and rejects unknown values or overlong reason', () => {
      for (const status of Object.values(MilestoneStatus)) {
        assert.equal(milestoneStatusSchema.safeParse({ status }).success, true);
      }
      assert.equal(milestoneStatusSchema.safeParse({ status: 'DONE' }).success, false);
      assert.equal(
        milestoneStatusSchema.safeParse({ status: MilestoneStatus.REJECTED, reason: 'x'.repeat(501) })
          .success,
        false
      );
    });
  });
});
