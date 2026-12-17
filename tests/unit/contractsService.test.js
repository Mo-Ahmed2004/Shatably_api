import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  ContractStatus,
  JobPostStatus,
  MilestoneStatus,
  NotificationType,
  PaymentStatus,
  ReviewStatus,
} from '@prisma/client';
import { PLATFORM_FEE_PERCENT, ROLES } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockTx = { __tx: true };

const mockContractRepo = {
  findDetails: mock.fn(),
  list: mock.fn(),
  countActiveOrIncompleteForPost: mock.fn(),
  existsBetween: mock.fn(),
  create: mock.fn(),
  updateStatusGuarded: mock.fn(),
};

const mockMilestoneRepo = {
  findById: mock.fn(),
  countNotCompleted: mock.fn(),
  updateStatusGuarded: mock.fn(),
};

const mockPaymentRepo = {
  findByMilestoneIds: mock.fn(),
  create: mock.fn(),
};

const mockPostRepo = {
  updateStatusGuarded: mock.fn(),
};

const mockNotifications = {
  notify: mock.fn(),
  notifyMany: mock.fn(),
};

const mockTransaction = {
  runInTransaction: mock.fn(async (work) => work(mockTx)),
};

let contractService;

before(async () => {
  mock.module('../../src/repositories/contracts.js', { exports: mockContractRepo });
  mock.module('../../src/repositories/milestones.js', { exports: mockMilestoneRepo });
  mock.module('../../src/repositories/payments.js', { exports: mockPaymentRepo });
  mock.module('../../src/repositories/posts.js', { exports: mockPostRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });

  contractService = await import('../../src/services/contracts.js');
});

const clientViewer = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const providerViewer = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-2', role: ROLES.PROVIDER };
const adminViewer = { u_id: 'admin-1', role: ROLES.ADMIN };

const makeContract = (overrides = {}) => ({
  c_id: 'contract-1',
  app_id: 'app-1',
  status: ContractStatus.ACTIVE,
  created_at: new Date('2026-12-10T10:00:00Z'),
  review: null,
  application: {
    app_id: 'app-1',
    bid: '12000.00',
    start_date: new Date('2027-01-10T00:00:00Z'),
    duration: '3 weeks',
    provider_id: providerViewer.u_id,
    jobPost: {
      post_id: 'post-1',
      title: 'Kitchen plumbing',
      posted_by: clientViewer.u_id,
      status: JobPostStatus.IN_PROGRESS,
      client: {
        user: {
          u_id: clientViewer.u_id,
          fname: 'Ali',
          lname: 'Nour',
          phone_num: '01000000001',
          email: 'ali@example.com',
        },
      },
    },
    provider: {
      user: {
        u_id: providerViewer.u_id,
        fname: 'Mona',
        lname: 'Hassan',
        phone_num: '01100000002',
        email: 'mona@example.com',
      },
    },
    milestones: [
      {
        m_id: 'ms-1',
        app_id: 'app-1',
        title: 'Ms1',
        description: 'Pipes',
        amount: '4000.00',
        due_date: new Date('2027-01-15T00:00:00Z'),
        status: MilestoneStatus.COMPLETED,
        payment: {
          p_id: 'pay-1',
          milestone_id: 'ms-1',
          fee_percent: '10.00',
          status: PaymentStatus.UNPAID,
        },
      },
      {
        m_id: 'ms-2',
        app_id: 'app-1',
        title: 'Ms2',
        description: null,
        amount: '8000.00',
        due_date: new Date('2027-01-30T00:00:00Z'),
        status: MilestoneStatus.SUBMITTED,
        payment: null,
      },
    ],
  },
  ...overrides,
});

describe('contractsService', () => {
  beforeEach(() => {
    [mockContractRepo, mockMilestoneRepo, mockPaymentRepo, mockPostRepo, mockNotifications].forEach(
      (group) => Object.values(group).forEach((fn) => fn.mock.resetCalls())
    );
    mockTransaction.runInTransaction.mock.resetCalls();
  });

  describe('listContracts & getContract', () => {
    it('enforces viewer scope and computes milestone progress in listContracts', async () => {
      mockContractRepo.list.mock.mockImplementationOnce(async () => ({
        items: [makeContract()],
        total: 1,
      }));

      const res = await contractService.listContracts(clientViewer, {
        page: 1,
        limit: 20,
        clientId: 'spoofed-client',
      });

      assert.equal(mockContractRepo.list.mock.calls[0].arguments[0].clientId, clientViewer.u_id);
      assert.equal(res.items.length, 1);
      assert.deepEqual(res.items[0].progress, { completed: 1, total: 2 });
      assert.deepEqual(res.items[0].counterpart, {
        u_id: providerViewer.u_id,
        name: 'Mona Hassan',
        role: ROLES.PROVIDER,
      });
      assert.equal('phone_num' in res.items[0].counterpart, false);
    });

    it('returns §8.2 shape with payment: null for non-COMPLETED milestones and computed totals for COMPLETED', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());

      const res = await contractService.getContract(clientViewer, 'contract-1');

      assert.equal(res.contract.c_id, 'contract-1');
      assert.equal(res.post.title, 'Kitchen plumbing');
      assert.equal(res.counterpart.phone_num, '01100000002');
      assert.equal(res.counterpart.role, ROLES.PROVIDER);
      assert.equal(res.application.bid, '12000.00');
      assert.deepEqual(res.milestones[0].payment, {
        p_id: 'pay-1',
        status: PaymentStatus.UNPAID,
        fee_amount: '400.00',
        total_amount: '4400.00',
      });
      assert.equal(res.milestones[0].permissions.canUploadPayment, true);
      assert.equal(res.milestones[1].payment, null);
      assert.deepEqual(res.milestones[1].permissions, {
        allowedStatuses: [MilestoneStatus.COMPLETED, MilestoneStatus.REJECTED],
        canUploadPayment: false,
      });
      assert.deepEqual(res.permissions, {
        canChangeStatus: false,
        canChat: true,
        canReview: false,
      });
    });

    it('returns both client and provider for admin viewers and 404 for non-participants', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      const adminRes = await contractService.getContract(adminViewer, 'contract-1');
      assert.equal(adminRes.client.u_id, clientViewer.u_id);
      assert.equal(adminRes.provider.u_id, providerViewer.u_id);
      assert.equal(adminRes.permissions.canChangeStatus, true);
      assert.equal(adminRes.permissions.canChat, false);

      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      await assert.rejects(
        () => contractService.getContract(otherClient, 'contract-1'),
        (err) => err.statusCode === 404
      );

      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      await assert.rejects(
        () => contractService.getContract(otherProvider, 'contract-1'),
        (err) => err.statusCode === 404
      );
    });
  });

  describe('getContract review', () => {
    const reviewedContract = (status) =>
      makeContract({
        status: ContractStatus.COMPLETED,
        review: { r_id: 'review-1', rating: 5, comment: 'Great', status, created_at: null },
      });
    const getAs = (viewer, contract) => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => contract);
      return contractService.getContract(viewer, 'contract-1');
    };

    it('lets the client review a completed contract once', async () => {
      const open = await getAs(clientViewer, makeContract({ status: ContractStatus.COMPLETED }));
      assert.equal(open.review, null);
      assert.equal(open.permissions.canReview, true);
    });

    it('returns the review and turns canReview off once reviewed', async () => {
      const done = await getAs(clientViewer, reviewedContract(ReviewStatus.PUBLISHED));
      assert.equal(done.review.r_id, 'review-1');
      assert.equal(done.review.contract_id, 'contract-1');
      assert.equal(done.review.author.name, 'Ali N.');
      assert.equal(done.review.permissions.canEdit, true);
      assert.equal(done.permissions.canReview, false);
    });

    it('hides an unpublished review from the provider but not from the client or admins', async () => {
      const hidden = reviewedContract(ReviewStatus.UNPUBLISHED);

      const providerView = await getAs(providerViewer, hidden);
      assert.equal(providerView.review, null);

      const adminView = await getAs(adminViewer, hidden);
      assert.equal(adminView.review.status, ReviewStatus.UNPUBLISHED);

      const clientView = await getAs(clientViewer, hidden);
      assert.equal(clientView.review.status, ReviewStatus.UNPUBLISHED);
      assert.equal(clientView.permissions.canReview, false);
    });
  });

  describe('changeContractStatus', () => {
    it('terminates an active contract and notifies both parties', async () => {
      const active = makeContract();
      const terminated = makeContract({ status: ContractStatus.TERMINATED });
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => active, 0);
      mockContractRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => terminated, 1);

      const res = await contractService.changeContractStatus(adminViewer, 'contract-1', {
        status: ContractStatus.TERMINATED,
      });

      assert.equal(res.contract.status, ContractStatus.TERMINATED);
      assert.equal(mockNotifications.notifyMany.mock.callCount(), 1);
      const [notifs, txArg] = mockNotifications.notifyMany.mock.calls[0].arguments;
      assert.equal(txArg, mockTx);
      assert.equal(notifs.length, 2);
      assert.equal(notifs[0].type, NotificationType.POST_STATUS);
      assert.match(notifs[0].message, /Kitchen plumbing/);
      assert.match(notifs[0].message, /TERMINATED/);
    });

    it('force-completes contract and auto-completes post when no other incomplete contracts exist', async () => {
      const active = makeContract();
      const completed = makeContract({ status: ContractStatus.COMPLETED });
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => active, 0);
      mockContractRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockContractRepo.countActiveOrIncompleteForPost.mock.mockImplementationOnce(async () => 0);
      mockPostRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => completed, 1);

      await contractService.changeContractStatus(adminViewer, 'contract-1', {
        status: ContractStatus.COMPLETED,
      });

      assert.deepEqual(mockPostRepo.updateStatusGuarded.mock.calls[0].arguments, [
        'post-1',
        JobPostStatus.IN_PROGRESS,
        JobPostStatus.COMPLETED,
        mockTx,
      ]);
    });

    it('throws 409 when guarded update returns count 0', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockContractRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 0 }));

      await assert.rejects(
        () =>
          contractService.changeContractStatus(adminViewer, 'contract-1', {
            status: ContractStatus.TERMINATED,
          }),
        (err) => err.statusCode === 409
      );
    });
  });

  describe('changeMilestoneStatus', () => {
    it('rejects provider trying COMPLETED (403) and client trying SUBMITTED (403)', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-2',
        app_id: 'app-1',
        title: 'Ms2',
        amount: '8000.00',
        status: MilestoneStatus.SUBMITTED,
        payment: null,
      }));
      await assert.rejects(
        () =>
          contractService.changeMilestoneStatus(providerViewer, 'contract-1', 'ms-2', {
            status: MilestoneStatus.COMPLETED,
          }),
        (err) => err.statusCode === 403
      );

      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-2',
        app_id: 'app-1',
        title: 'Ms2',
        amount: '8000.00',
        status: MilestoneStatus.PENDING,
        payment: null,
      }));
      await assert.rejects(
        () =>
          contractService.changeMilestoneStatus(clientViewer, 'contract-1', 'ms-2', {
            status: MilestoneStatus.SUBMITTED,
          }),
        (err) => err.statusCode === 403
      );
    });

    it('throws 404 when milestone belongs to a different contract', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-foreign',
        app_id: 'other-app',
        status: MilestoneStatus.PENDING,
      }));

      await assert.rejects(
        () =>
          contractService.changeMilestoneStatus(providerViewer, 'contract-1', 'ms-foreign', {
            status: MilestoneStatus.IN_PROGRESS,
          }),
        (err) => err.statusCode === 404
      );
    });

    it('throws 409 when contract is not ACTIVE', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () =>
        makeContract({ status: ContractStatus.TERMINATED })
      );
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-2',
        app_id: 'app-1',
        status: MilestoneStatus.PENDING,
      }));

      await assert.rejects(
        () =>
          contractService.changeMilestoneStatus(providerViewer, 'contract-1', 'ms-2', {
            status: MilestoneStatus.IN_PROGRESS,
          }),
        (err) => err.statusCode === 409 && /active/i.test(err.message)
      );
    });

    it('notifies provider on REJECTED', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-2',
        app_id: 'app-1',
        title: 'Ms2',
        amount: '8000.00',
        due_date: new Date('2027-01-30T00:00:00Z'),
        status: MilestoneStatus.SUBMITTED,
        payment: null,
      }));
      mockMilestoneRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));

      const res = await contractService.changeMilestoneStatus(clientViewer, 'contract-1', 'ms-2', {
        status: MilestoneStatus.REJECTED,
      });

      assert.equal(res.milestone.status, MilestoneStatus.REJECTED);
      assert.equal(res.contract.status, ContractStatus.ACTIVE);
      assert.equal(mockPaymentRepo.create.mock.callCount(), 0);
      const [notifArg, txArg] = mockNotifications.notify.mock.calls[0].arguments;
      assert.equal(txArg, mockTx);
      assert.equal(notifArg.recipientId, providerViewer.u_id);
      assert.equal(notifArg.type, NotificationType.MILESTONE_STATUS);
      assert.match(notifArg.message, /rejected/);
      assert.deepEqual(notifArg.attachTo, { model: 'milestone', id: 'ms-2' });
    });

    it('COMPLETED creates exactly one payment with PLATFORM_FEE_PERCENT in the same tx and leaves contract ACTIVE if more milestones remain', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-2',
        app_id: 'app-1',
        title: 'Ms2',
        amount: '4000.00',
        due_date: new Date('2027-01-30T00:00:00Z'),
        status: MilestoneStatus.SUBMITTED,
        payment: null,
      }));
      mockMilestoneRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockPaymentRepo.create.mock.mockImplementationOnce(async ({ milestone_id, fee_percent }) => ({
        p_id: 'pay-new',
        milestone_id,
        fee_percent,
        status: PaymentStatus.UNPAID,
      }));
      mockMilestoneRepo.countNotCompleted.mock.mockImplementationOnce(async () => 1);

      const res = await contractService.changeMilestoneStatus(clientViewer, 'contract-1', 'ms-2', {
        status: MilestoneStatus.COMPLETED,
      });

      assert.equal(mockPaymentRepo.create.mock.callCount(), 1);
      assert.deepEqual(mockPaymentRepo.create.mock.calls[0].arguments, [
        { milestone_id: 'ms-2', fee_percent: PLATFORM_FEE_PERCENT },
        mockTx,
      ]);
      assert.equal(mockContractRepo.updateStatusGuarded.mock.callCount(), 0);
      assert.equal(res.contract.status, ContractStatus.ACTIVE);
      assert.equal(res.milestone.payment.p_id, 'pay-new');
      assert.equal(res.milestone.payment.total_amount, '4400.00');
      assert.equal(res.milestone.permissions.canUploadPayment, true);
      assert.equal(mockNotifications.notify.mock.callCount(), 2);
      assert.equal(mockNotifications.notify.mock.calls[1].arguments[0].type, NotificationType.PAYMENT_STATUS);
      assert.match(mockNotifications.notify.mock.calls[1].arguments[0].message, /4400\.00/);
    });

    it('last milestone completes contract and then post when all post contracts are completed', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-2',
        app_id: 'app-1',
        title: 'Ms2',
        amount: '8000.00',
        due_date: new Date('2027-01-30T00:00:00Z'),
        status: MilestoneStatus.SUBMITTED,
        payment: null,
      }));
      mockMilestoneRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockPaymentRepo.create.mock.mockImplementationOnce(async ({ milestone_id, fee_percent }) => ({
        p_id: 'pay-2',
        milestone_id,
        fee_percent,
        status: PaymentStatus.UNPAID,
      }));
      mockMilestoneRepo.countNotCompleted.mock.mockImplementationOnce(async () => 0);
      mockContractRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockContractRepo.countActiveOrIncompleteForPost.mock.mockImplementationOnce(async () => 0);
      mockPostRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));

      const res = await contractService.changeMilestoneStatus(clientViewer, 'contract-1', 'ms-2', {
        status: MilestoneStatus.COMPLETED,
      });

      assert.equal(res.contract.status, ContractStatus.COMPLETED);
      assert.deepEqual(mockContractRepo.updateStatusGuarded.mock.calls[0].arguments, [
        'contract-1',
        ContractStatus.ACTIVE,
        ContractStatus.COMPLETED,
        mockTx,
      ]);
      assert.deepEqual(mockPostRepo.updateStatusGuarded.mock.calls[0].arguments, [
        'post-1',
        JobPostStatus.IN_PROGRESS,
        JobPostStatus.COMPLETED,
        mockTx,
      ]);
      assert.equal(mockNotifications.notifyMany.mock.callCount(), 1);
    });

    it('completes contract on last milestone but leaves post IN_PROGRESS if another contract is still ACTIVE', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-2',
        app_id: 'app-1',
        title: 'Ms2',
        amount: '8000.00',
        due_date: new Date('2027-01-30T00:00:00Z'),
        status: MilestoneStatus.SUBMITTED,
        payment: null,
      }));
      mockMilestoneRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockPaymentRepo.create.mock.mockImplementationOnce(async ({ milestone_id, fee_percent }) => ({
        p_id: 'pay-2',
        milestone_id,
        fee_percent,
        status: PaymentStatus.UNPAID,
      }));
      mockMilestoneRepo.countNotCompleted.mock.mockImplementationOnce(async () => 0);
      mockContractRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockContractRepo.countActiveOrIncompleteForPost.mock.mockImplementationOnce(async () => 1);

      const res = await contractService.changeMilestoneStatus(clientViewer, 'contract-1', 'ms-2', {
        status: MilestoneStatus.COMPLETED,
      });

      assert.equal(res.contract.status, ContractStatus.COMPLETED);
      assert.equal(mockPostRepo.updateStatusGuarded.mock.callCount(), 0);
    });

    it('throws 409 when milestone guarded update returns count 0', async () => {
      mockContractRepo.findDetails.mock.mockImplementationOnce(async () => makeContract());
      mockMilestoneRepo.findById.mock.mockImplementationOnce(async () => ({
        m_id: 'ms-2',
        app_id: 'app-1',
        title: 'Ms2',
        amount: '8000.00',
        status: MilestoneStatus.SUBMITTED,
        payment: null,
      }));
      mockMilestoneRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 0 }));

      await assert.rejects(
        () =>
          contractService.changeMilestoneStatus(clientViewer, 'contract-1', 'ms-2', {
            status: MilestoneStatus.COMPLETED,
          }),
        (err) => err.statusCode === 409
      );
      assert.equal(mockPaymentRepo.create.mock.callCount(), 0);
    });
  });
});
