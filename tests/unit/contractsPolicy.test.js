import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ContractStatus, MilestoneStatus, PaymentStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../../src/utils/constants.js';
import {
  relationToContract,
  canViewContract,
  contractScopeFor,
  milestonePermissions,
  contractPermissions,
} from '../../src/policies/contracts.js';

const client = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-2', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makeContract = (status = ContractStatus.ACTIVE) => ({
  c_id: 'contract-1',
  status,
  application: {
    app_id: 'app-1',
    provider_id: provider.u_id,
    jobPost: { posted_by: client.u_id },
  },
});

describe('contractsPolicy', () => {
  describe('relationToContract & canViewContract', () => {
    const contract = makeContract();

    it('identifies client, provider, admin, and unrelated viewers', () => {
      assert.equal(relationToContract(client, contract), ACTORS.CLIENT);
      assert.equal(relationToContract(provider, contract), ACTORS.PROVIDER);
      assert.equal(relationToContract(admin, contract), ACTORS.ADMIN);
      assert.equal(relationToContract(otherClient, contract), ACTORS.NONE);
      assert.equal(relationToContract(otherProvider, contract), ACTORS.NONE);
      assert.equal(relationToContract(null, contract), ACTORS.NONE);
      assert.equal(relationToContract(client, null), ACTORS.NONE);
    });

    it('allows participants and admins to view; hides from unrelated client/provider', () => {
      assert.equal(canViewContract(client, contract), true);
      assert.equal(canViewContract(provider, contract), true);
      assert.equal(canViewContract(admin, contract), true);
      assert.equal(canViewContract(otherClient, contract), false);
      assert.equal(canViewContract(otherProvider, contract), false);
    });
  });

  describe('contractScopeFor', () => {
    it('returns the right scope per role', () => {
      assert.deepEqual(contractScopeFor(client), { clientId: client.u_id });
      assert.deepEqual(contractScopeFor(provider), { providerId: provider.u_id });
      assert.deepEqual(contractScopeFor(admin), {});
    });
  });

  describe('milestonePermissions', () => {
    const activeContract = makeContract(ContractStatus.ACTIVE);
    const terminatedContract = makeContract(ContractStatus.TERMINATED);
    const completedContract = makeContract(ContractStatus.COMPLETED);

    it('returns [IN_PROGRESS, SUBMITTED] for provider on PENDING milestone', () => {
      const perms = milestonePermissions(provider, activeContract, {
        status: MilestoneStatus.PENDING,
        payment: null,
      });
      assert.deepEqual(perms, {
        allowedStatuses: [MilestoneStatus.IN_PROGRESS, MilestoneStatus.SUBMITTED],
        canUploadPayment: false,
      });
    });

    it('returns [COMPLETED, REJECTED] for client on SUBMITTED milestone', () => {
      const perms = milestonePermissions(client, activeContract, {
        status: MilestoneStatus.SUBMITTED,
        payment: null,
      });
      assert.deepEqual(perms, {
        allowedStatuses: [MilestoneStatus.COMPLETED, MilestoneStatus.REJECTED],
        canUploadPayment: false,
      });
    });

    it('returns empty allowedStatuses for admin on any milestone status', () => {
      for (const status of Object.values(MilestoneStatus)) {
        assert.deepEqual(
          milestonePermissions(admin, activeContract, { status, payment: null }).allowedStatuses,
          []
        );
      }
    });

    it('returns empty allowedStatuses for any viewer on a TERMINATED or COMPLETED contract', () => {
      for (const viewer of [client, provider, admin]) {
        assert.deepEqual(
          milestonePermissions(viewer, terminatedContract, {
            status: MilestoneStatus.PENDING,
            payment: null,
          }).allowedStatuses,
          []
        );
        assert.deepEqual(
          milestonePermissions(viewer, completedContract, {
            status: MilestoneStatus.SUBMITTED,
            payment: null,
          }).allowedStatuses,
          []
        );
      }
    });

    it('enables canUploadPayment only for client with UNPAID or REJECTED payment', () => {
      const unpaidMs = {
        status: MilestoneStatus.COMPLETED,
        payment: { status: PaymentStatus.UNPAID },
      };
      const rejectedMs = {
        status: MilestoneStatus.COMPLETED,
        payment: { status: PaymentStatus.REJECTED },
      };
      const pendingVerifMs = {
        status: MilestoneStatus.COMPLETED,
        payment: { status: PaymentStatus.PENDING_VERIFICATION },
      };
      const paidMs = {
        status: MilestoneStatus.COMPLETED,
        payment: { status: PaymentStatus.COMPLETED },
      };

      assert.equal(milestonePermissions(client, activeContract, unpaidMs).canUploadPayment, true);
      assert.equal(milestonePermissions(client, completedContract, unpaidMs).canUploadPayment, true);
      assert.equal(milestonePermissions(client, activeContract, rejectedMs).canUploadPayment, true);
      assert.equal(milestonePermissions(client, activeContract, pendingVerifMs).canUploadPayment, false);
      assert.equal(milestonePermissions(client, activeContract, paidMs).canUploadPayment, false);
      assert.equal(milestonePermissions(provider, activeContract, unpaidMs).canUploadPayment, false);
      assert.equal(milestonePermissions(admin, activeContract, unpaidMs).canUploadPayment, false);
    });
  });

  describe('contractPermissions', () => {
    it('reflects admin status override, participant chat, and no review on active contracts', () => {
      const active = makeContract(ContractStatus.ACTIVE);
      const completed = makeContract(ContractStatus.COMPLETED);

      assert.deepEqual(contractPermissions(client, active), {
        canChangeStatus: false,
        canChat: true,
        canReview: false,
      });
      assert.deepEqual(contractPermissions(provider, active), {
        canChangeStatus: false,
        canChat: true,
        canReview: false,
      });
      assert.deepEqual(contractPermissions(admin, active), {
        canChangeStatus: true,
        canChat: false,
        canReview: false,
      });
      assert.deepEqual(contractPermissions(admin, completed), {
        canChangeStatus: false,
        canChat: false,
        canReview: false,
      });
      assert.equal(contractPermissions(client, active, { providerVerified: false }).canChat, false);
    });

    it('sets canReview for the client of a completed contract until it is reviewed', () => {
      const completed = makeContract(ContractStatus.COMPLETED);
      const reviewed = { ...completed, review: { r_id: 'review-1' } };

      assert.equal(contractPermissions(client, completed).canReview, true);
      assert.equal(contractPermissions(provider, completed).canReview, false);
      assert.equal(contractPermissions(client, reviewed).canReview, false);
    });
  });
});
