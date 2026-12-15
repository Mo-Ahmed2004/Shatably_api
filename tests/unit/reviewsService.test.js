import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ContractStatus, NotificationType, ReviewStatus } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockTx = { __tx: true };

const mockReviewRepo = {
  findById: mock.fn(),
  list: mock.fn(),
  averageRatingForProvider: mock.fn(async () => ({ _avg: { rating: 4 } })),
  create: mock.fn(),
  update: mock.fn(),
  updateStatusGuarded: mock.fn(),
};
const mockContractRepo = { findDetails: mock.fn() };
const mockProviderRepo = { updateAvgRating: mock.fn() };
const mockNotifications = { notify: mock.fn() };
const mockTransaction = { runInTransaction: mock.fn(async (work) => work(mockTx)) };

let reviewService;

before(async () => {
  mock.module('../../src/repositories/reviews.js', { exports: mockReviewRepo });
  mock.module('../../src/repositories/contracts.js', { exports: mockContractRepo });
  mock.module('../../src/repositories/providers.js', { exports: mockProviderRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });

  reviewService = await import('../../src/services/reviews.js');
});

const client = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makeContract = (overrides = {}) => ({
  c_id: 'contract-1',
  status: ContractStatus.COMPLETED,
  review: null,
  application: {
    provider_id: provider.u_id,
    jobPost: {
      post_id: 'post-1',
      title: 'Kitchen plumbing',
      posted_by: client.u_id,
      client: { user: { fname: 'Ali', lname: 'Nour' } },
    },
  },
  ...overrides,
});

const makeReview = (overrides = {}) => ({
  r_id: 'review-1',
  contract_id: 'contract-1',
  rating: 5,
  comment: 'Great work',
  status: ReviewStatus.PUBLISHED,
  created_at: new Date('2026-12-16T10:00:00Z'),
  contract: makeContract(),
  ...overrides,
});

const returnsOnce = (fn, value) => fn.mock.mockImplementationOnce(async () => value);

const assertRecomputedInTx = () => {
  assert.equal(mockReviewRepo.averageRatingForProvider.mock.callCount(), 1);
  assert.deepEqual(mockReviewRepo.averageRatingForProvider.mock.calls[0].arguments, [
    provider.u_id,
    mockTx,
  ]);
  assert.deepEqual(mockProviderRepo.updateAvgRating.mock.calls[0].arguments, [
    provider.u_id,
    4,
    mockTx,
  ]);
};

const assertNothingWritten = () => {
  assert.equal(mockTransaction.runInTransaction.mock.callCount(), 0);
  assert.equal(mockProviderRepo.updateAvgRating.mock.callCount(), 0);
};

describe('reviewsService', () => {
  beforeEach(() => {
    [mockReviewRepo, mockContractRepo, mockProviderRepo, mockNotifications, mockTransaction].forEach(
      (group) => Object.values(group).forEach((fn) => fn.mock.resetCalls())
    );
  });

  describe('recomputeProviderRating', () => {
    it('rounds the average to 2 decimals', async () => {
      returnsOnce(mockReviewRepo.averageRatingForProvider, { _avg: { rating: 4.666666 } });
      await reviewService.recomputeProviderRating('prov-1', mockTx);
      assert.deepEqual(mockProviderRepo.updateAvgRating.mock.calls[0].arguments, [
        'prov-1',
        4.67,
        mockTx,
      ]);
    });

    it('stores null when the provider has no published reviews', async () => {
      returnsOnce(mockReviewRepo.averageRatingForProvider, { _avg: { rating: null } });
      await reviewService.recomputeProviderRating('prov-1', mockTx);
      assert.equal(mockProviderRepo.updateAvgRating.mock.calls[0].arguments[1], null);
    });
  });

  describe('createReview', () => {
    it('creates, recomputes the rating and notifies the provider in one transaction', async () => {
      returnsOnce(mockContractRepo.findDetails, makeContract());
      returnsOnce(mockReviewRepo.create, makeReview());

      const review = await reviewService.createReview(client, 'contract-1', {
        rating: 5,
        comment: 'Great work',
      });

      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 1);
      assert.deepEqual(mockReviewRepo.create.mock.calls[0].arguments, [
        { contract_id: 'contract-1', rating: 5, comment: 'Great work' },
        mockTx,
      ]);
      assertRecomputedInTx();

      const [notification, tx] = mockNotifications.notify.mock.calls[0].arguments;
      assert.equal(tx, mockTx);
      assert.equal(notification.recipientId, provider.u_id);
      assert.equal(notification.type, NotificationType.NEW_REVIEW);
      assert.equal(notification.link, '/providers/me');
      assert.match(notification.message, /Kitchen plumbing/);

      assert.equal(review.r_id, 'review-1');
      assert.equal(review.permissions.canEdit, true);
    });

    it('returns 404 for a missing contract and for an unrelated client', async () => {
      for (const [viewer, contract] of [[client, null], [otherClient, makeContract()]]) {
        returnsOnce(mockContractRepo.findDetails, contract);
        await assert.rejects(
          () => reviewService.createReview(viewer, 'contract-1', { rating: 5 }),
          (err) => err.statusCode === 404
        );
      }
      assertNothingWritten();
    });

    it('rejects the provider of the contract with 403', async () => {
      returnsOnce(mockContractRepo.findDetails, makeContract());
      await assert.rejects(
        () => reviewService.createReview(provider, 'contract-1', { rating: 5 }),
        { statusCode: 403, message: 'Only the client of this contract can review it' }
      );
      assertNothingWritten();
    });

    it('rejects ACTIVE and TERMINATED contracts with 409', async () => {
      for (const status of [ContractStatus.ACTIVE, ContractStatus.TERMINATED]) {
        returnsOnce(mockContractRepo.findDetails, makeContract({ status }));
        await assert.rejects(
          () => reviewService.createReview(client, 'contract-1', { rating: 5 }),
          { statusCode: 409, message: 'You can review a contract only after it is completed' }
        );
      }
      assertNothingWritten();
    });

    it('rejects a second review with 409, even if the first is unpublished', async () => {
      const review = { r_id: 'review-1', status: ReviewStatus.UNPUBLISHED };
      returnsOnce(mockContractRepo.findDetails, makeContract({ review }));
      await assert.rejects(
        () => reviewService.createReview(client, 'contract-1', { rating: 5 }),
        { statusCode: 409, message: 'This contract has already been reviewed' }
      );
      assertNothingWritten();
    });
  });

  describe('listReviews', () => {
    const query = { page: 1, limit: 20 };

    it('forces PUBLISHED for non-admins and shows the author as first name + initial', async () => {
      returnsOnce(mockReviewRepo.list, { items: [makeReview()], total: 1 });

      const res = await reviewService.listReviews(otherClient, {
        ...query,
        providerId: 'prov-1',
        status: ReviewStatus.UNPUBLISHED,
      });

      const args = mockReviewRepo.list.mock.calls[0].arguments[0];
      assert.equal(args.status, ReviewStatus.PUBLISHED);
      assert.equal(args.providerId, 'prov-1');
      assert.deepEqual(res.meta, { page: 1, limit: 20, total: 1, pages: 1 });
      assert.deepEqual(res.items[0], {
        r_id: 'review-1',
        contract_id: 'contract-1',
        provider_id: 'prov-1',
        rating: 5,
        comment: 'Great work',
        status: ReviewStatus.PUBLISHED,
        created_at: new Date('2026-12-16T10:00:00Z'),
        author: { name: 'Ali N.' },
        post: { post_id: 'post-1', title: 'Kitchen plumbing' },
        permissions: { canEdit: false, allowedStatuses: [] },
      });
    });

    it('honours the status filter for admins', async () => {
      returnsOnce(mockReviewRepo.list, { items: [], total: 0 });
      await reviewService.listReviews(admin, { ...query, status: ReviewStatus.UNPUBLISHED });
      const args = mockReviewRepo.list.mock.calls[0].arguments[0];
      assert.equal(args.status, ReviewStatus.UNPUBLISHED);
      assert.equal(args.providerId, undefined);
    });

    it('resolves providerId=me to the viewer', async () => {
      returnsOnce(mockReviewRepo.list, { items: [], total: 0 });
      await reviewService.listReviews(provider, { ...query, providerId: 'me' });
      assert.equal(mockReviewRepo.list.mock.calls[0].arguments[0].providerId, provider.u_id);
    });
  });

  describe('updateReview', () => {
    it('lets the author edit and recomputes the rating in the same transaction', async () => {
      returnsOnce(mockReviewRepo.findById, makeReview());
      returnsOnce(mockReviewRepo.update, makeReview({ rating: 3 }));

      const review = await reviewService.updateReview(client, 'review-1', { rating: 3 });

      assert.deepEqual(mockReviewRepo.update.mock.calls[0].arguments, [
        'review-1',
        { rating: 3 },
        mockTx,
      ]);
      assertRecomputedInTx();
      assert.equal(review.rating, 3);
      assert.equal(mockNotifications.notify.mock.callCount(), 0);
    });

    it('rejects the provider and other clients with 403', async () => {
      for (const viewer of [provider, otherClient]) {
        returnsOnce(mockReviewRepo.findById, makeReview());
        await assert.rejects(() => reviewService.updateReview(viewer, 'review-1', { rating: 1 }), {
          statusCode: 403,
          message: 'You can only edit your own review',
        });
      }
      assertNothingWritten();
    });

    it('returns 404 for a missing review or one hidden from the viewer', async () => {
      const hidden = makeReview({ status: ReviewStatus.UNPUBLISHED });
      for (const [viewer, review] of [[client, null], [otherClient, hidden], [provider, hidden]]) {
        returnsOnce(mockReviewRepo.findById, review);
        await assert.rejects(
          () => reviewService.updateReview(viewer, 'review-1', { rating: 1 }),
          (err) => err.statusCode === 404
        );
      }
      assertNothingWritten();
    });
  });

  describe('changeReviewStatus', () => {
    const unpublish = { status: ReviewStatus.UNPUBLISHED };

    it('uses a guarded update and recomputes in the same transaction', async () => {
      returnsOnce(mockReviewRepo.findById, makeReview());
      returnsOnce(mockReviewRepo.updateStatusGuarded, { count: 1 });

      const review = await reviewService.changeReviewStatus(admin, 'review-1', unpublish);

      assert.deepEqual(mockReviewRepo.updateStatusGuarded.mock.calls[0].arguments, [
        'review-1',
        ReviewStatus.PUBLISHED,
        ReviewStatus.UNPUBLISHED,
        mockTx,
      ]);
      assertRecomputedInTx();
      assert.equal(review.status, ReviewStatus.UNPUBLISHED);
      assert.deepEqual(review.permissions.allowedStatuses, [ReviewStatus.PUBLISHED]);
      assert.equal(mockNotifications.notify.mock.callCount(), 0);
    });

    it('returns 404 for a missing review and 409 for a no-op', async () => {
      returnsOnce(mockReviewRepo.findById, null);
      await assert.rejects(
        () => reviewService.changeReviewStatus(admin, 'review-x', unpublish),
        (err) => err.statusCode === 404
      );

      returnsOnce(mockReviewRepo.findById, makeReview({ status: ReviewStatus.UNPUBLISHED }));
      await assert.rejects(
        () => reviewService.changeReviewStatus(admin, 'review-1', unpublish),
        (err) => err.statusCode === 409
      );
      assertNothingWritten();
    });

    it('returns 409 without recomputing when the guarded update matches nothing', async () => {
      returnsOnce(mockReviewRepo.findById, makeReview());
      returnsOnce(mockReviewRepo.updateStatusGuarded, { count: 0 });
      await assert.rejects(
        () => reviewService.changeReviewStatus(admin, 'review-1', unpublish),
        (err) => err.statusCode === 409
      );
      assert.equal(mockProviderRepo.updateAvgRating.mock.callCount(), 0);
    });
  });
});
