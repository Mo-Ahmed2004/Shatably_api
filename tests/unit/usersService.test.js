import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationType, UserStatus } from '@prisma/client';
import { ADMIN_ROLES, ROLES, STORAGE } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockTx = { __tx: true };

const mockUserRepo = {
  findById: mock.fn(),
  list: mock.fn(),
  countActiveSuperAdmins: mock.fn(),
  updateProfile: mock.fn(),
  updateStatus: mock.fn(),
  countActiveContracts: mock.fn(),
  countDuePayments: mock.fn(),
  findAccountFootprint: mock.fn(),
  deleteAccount: mock.fn(),
};

const mockAuthRepo = {
  publicUserSelect: {},
  findUserByEmailOrPhone: mock.fn(),
  revokeAllUserTokens: mock.fn(),
  findUserById: mock.fn(),
};

const mockAuthService = {
  getMe: mock.fn(),
};

const mockNotifications = {
  notify: mock.fn(),
};

const mockTransaction = {
  runInTransaction: mock.fn(async (work) => work(mockTx)),
};

const mockReviewsService = {
  recomputeProviderRating: mock.fn(async () => null),
};

const mockPassword = {
  hashPassword: mock.fn(),
  verifyPassword: mock.fn(async () => true),
};

const mockStorage = {
  deleteFiles: mock.fn(async () => []),
};

let userService;

before(async () => {
  mock.module('../../src/repositories/users.js', { exports: mockUserRepo });
  mock.module('../../src/repositories/auth.js', { exports: mockAuthRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/auth.js', { exports: mockAuthService });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });
  mock.module('../../src/services/reviews.js', { exports: mockReviewsService });
  mock.module('../../src/utils/password.js', { exports: mockPassword });
  mock.module('../../src/utils/storage.js', { exports: mockStorage });

  userService = await import('../../src/services/users.js');
});

describe('usersService', () => {
  const superAdmin = { u_id: 'admin-1', role: ROLES.ADMIN, adminRole: ADMIN_ROLES.SUPER_ADMIN };
  const clientViewer = { u_id: 'client-1', role: ROLES.CLIENT };

  beforeEach(() => {
    Object.values(mockUserRepo).forEach((fn) => fn.mock.resetCalls());
    mockAuthRepo.findUserByEmailOrPhone.mock.resetCalls();
    mockAuthRepo.revokeAllUserTokens.mock.resetCalls();
    mockAuthRepo.findUserById.mock.resetCalls();
    mockAuthService.getMe.mock.resetCalls();
    mockNotifications.notify.mock.resetCalls();
    mockTransaction.runInTransaction.mock.resetCalls();
    mockReviewsService.recomputeProviderRating.mock.resetCalls();
    mockPassword.verifyPassword.mock.resetCalls();
    mockStorage.deleteFiles.mock.resetCalls();
  });

  describe('updateMe', () => {
    it('throws 409 when changing email to another user email', async () => {
      mockAuthRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => ({
        email: 'taken@example.com',
        phone_num: '01000000000',
      }));

      await assert.rejects(
        () => userService.updateMe(clientViewer, { email: 'taken@example.com' }),
        (err) => err.statusCode === 409 && /email already exists/i.test(err.message)
      );
      assert.equal(mockUserRepo.updateProfile.mock.callCount(), 0);
    });

    it('passes excludeUserId so keeping own email succeeds and returns authService.getMe', async () => {
      mockAuthRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => null);
      mockUserRepo.updateProfile.mock.mockImplementationOnce(async () => ({}));
      const expectedMe = { u_id: 'client-1', email: 'mine@example.com', role: ROLES.CLIENT };
      mockAuthService.getMe.mock.mockImplementationOnce(async () => expectedMe);

      const res = await userService.updateMe(clientViewer, {
        email: 'mine@example.com',
        city: 'Alexandria',
      });

      assert.deepEqual(res, expectedMe);
      assert.deepEqual(mockAuthRepo.findUserByEmailOrPhone.mock.calls[0].arguments, [
        'mine@example.com',
        undefined,
        'client-1',
      ]);
      assert.equal(mockUserRepo.updateProfile.mock.callCount(), 1);
      assert.equal(mockAuthService.getMe.mock.callCount(), 1);
    });
  });

  describe('listUsers & getUser', () => {
    it('returns formatted paginated items and meta', async () => {
      mockUserRepo.list.mock.mockImplementationOnce(async () => ({
        items: [
          {
            u_id: 'u-1',
            fname: 'Ahmed',
            admin: { role: ADMIN_ROLES.MODERATOR },
            client: null,
            provider: null,
          },
        ],
        total: 1,
      }));

      const res = await userService.listUsers(superAdmin, { page: 1, limit: 20 });
      assert.deepEqual(mockUserRepo.list.mock.calls[0].arguments[0], {
        page: 1,
        limit: 20,
        excludeUserId: 'admin-1',
      });
      assert.equal(res.items[0].role, ROLES.ADMIN);
      assert.equal(res.items[0].admin_role, ADMIN_ROLES.MODERATOR);
      assert.deepEqual(res.meta, { page: 1, limit: 20, total: 1, pages: 1 });
    });

    it('throws 404 when getUser cannot find user', async () => {
      mockUserRepo.findById.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () => userService.getUser(superAdmin, 'missing-id'),
        (err) => err.statusCode === 404
      );
    });
  });

  describe('deleteMe', () => {
    const providerViewer = { u_id: 'provider-1', role: ROLES.PROVIDER };
    const activeUser = (u_id) => ({ u_id, password: 'stored-hash', status: UserStatus.ACTIVE });
    const emptyFootprint = { contracts: [], paymentProofs: [], postPhotos: [], providerDocs: [] };

    const arrangeSettledAccount = (u_id, footprint = emptyFootprint) => {
      mockAuthRepo.findUserById.mock.mockImplementationOnce(async () => activeUser(u_id));
      mockUserRepo.countActiveContracts.mock.mockImplementationOnce(async () => 0);
      mockUserRepo.countDuePayments.mock.mockImplementationOnce(async () => 0);
      mockUserRepo.findAccountFootprint.mock.mockImplementationOnce(async () => footprint);
      mockUserRepo.deleteAccount.mock.mockImplementationOnce(async () => undefined);
    };

    it('throws 404 when the account no longer exists', async () => {
      mockAuthRepo.findUserById.mock.mockImplementationOnce(async () => null);

      await assert.rejects(
        () => userService.deleteMe(clientViewer, { password: 'Password123!' }),
        (err) => err.statusCode === 404
      );
      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 0);
    });

    it('throws 403 for a suspended or banned account', async () => {
      mockAuthRepo.findUserById.mock.mockImplementationOnce(async () => ({
        ...activeUser('client-1'),
        status: UserStatus.SUSPENDED,
      }));

      await assert.rejects(
        () => userService.deleteMe(clientViewer, { password: 'Password123!' }),
        (err) => err.statusCode === 403 && /not active/i.test(err.message)
      );
      assert.equal(mockPassword.verifyPassword.mock.callCount(), 0);
      assert.equal(mockUserRepo.deleteAccount.mock.callCount(), 0);
    });

    it('throws 401 when the password is wrong and deletes nothing', async () => {
      mockAuthRepo.findUserById.mock.mockImplementationOnce(async () => activeUser('client-1'));
      mockPassword.verifyPassword.mock.mockImplementationOnce(async () => false);

      await assert.rejects(
        () => userService.deleteMe(clientViewer, { password: 'WrongPass1!' }),
        (err) => err.statusCode === 401 && /password is incorrect/i.test(err.message)
      );
      assert.deepEqual(mockPassword.verifyPassword.mock.calls[0].arguments, [
        'stored-hash',
        'WrongPass1!',
      ]);
      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 0);
      assert.equal(mockUserRepo.deleteAccount.mock.callCount(), 0);
    });

    it('throws 409 while the user has an active contract', async () => {
      mockAuthRepo.findUserById.mock.mockImplementationOnce(async () => activeUser('client-1'));
      mockUserRepo.countActiveContracts.mock.mockImplementationOnce(async () => 1);
      mockUserRepo.countDuePayments.mock.mockImplementationOnce(async () => 0);

      await assert.rejects(
        () => userService.deleteMe(clientViewer, { password: 'Password123!' }),
        (err) => err.statusCode === 409 && /active contracts/i.test(err.message)
      );
      assert.equal(mockUserRepo.countActiveContracts.mock.calls[0].arguments[1], mockTx);
      assert.equal(mockUserRepo.deleteAccount.mock.callCount(), 0);
      assert.equal(mockStorage.deleteFiles.mock.callCount(), 0);
    });

    it('throws 409 while a payment on the user contracts is still due', async () => {
      mockAuthRepo.findUserById.mock.mockImplementationOnce(async () => activeUser('provider-1'));
      mockUserRepo.countActiveContracts.mock.mockImplementationOnce(async () => 0);
      mockUserRepo.countDuePayments.mock.mockImplementationOnce(async () => 1);

      await assert.rejects(
        () => userService.deleteMe(providerViewer, { password: 'Password123!' }),
        (err) => err.statusCode === 409 && /still due/i.test(err.message)
      );
      assert.equal(mockUserRepo.deleteAccount.mock.callCount(), 0);
    });

    it('deletes a client with contracts in one transaction, recomputes other providers ratings, and removes stored files', async () => {
      arrangeSettledAccount('client-1', {
        contracts: [
          {
            c_id: 'contract-1',
            application: { provider_id: 'provider-9' },
            review: { r_id: 'review-1' },
            contractPortfolio: {
              pid: 'portfolio-1',
              portfolioItem: { images: [{ image_url: 'portfolio/a.png' }] },
            },
          },
          {
            c_id: 'contract-2',
            application: { provider_id: 'provider-8' },
            review: null,
            contractPortfolio: null,
          },
        ],
        paymentProofs: [{ verification_img: 'payment-proofs/p.png' }],
        postPhotos: [{ photo_url: 'post-photos/x.png' }],
        providerDocs: [],
      });

      const res = await userService.deleteMe(clientViewer, { password: 'Password123!' });

      assert.equal(res, undefined);
      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 1);
      const [deletedId, deletion, tx] = mockUserRepo.deleteAccount.mock.calls[0].arguments;
      assert.equal(deletedId, 'client-1');
      assert.equal(tx, mockTx);
      assert.deepEqual(deletion.contractIds, ['contract-1', 'contract-2']);
      assert.deepEqual(deletion.portfolioIds, ['portfolio-1']);

      // Only providers whose reviews were removed get their rating recomputed
      assert.equal(mockReviewsService.recomputeProviderRating.mock.callCount(), 1);
      assert.deepEqual(mockReviewsService.recomputeProviderRating.mock.calls[0].arguments, [
        'provider-9',
        mockTx,
      ]);

      const storageCalls = mockStorage.deleteFiles.mock.calls.map((c) => c.arguments);
      assert.deepEqual(storageCalls, [
        [['post-photos/x.png', 'portfolio/a.png'], STORAGE.VISIBILITY.PUBLIC],
        [['payment-proofs/p.png'], STORAGE.VISIBILITY.PRIVATE],
      ]);
    });

    it('deletes a provider and never recomputes the rating of the deleted provider', async () => {
      arrangeSettledAccount('provider-1', {
        contracts: [
          {
            c_id: 'contract-3',
            application: { provider_id: 'provider-1' },
            review: { r_id: 'review-3' },
            contractPortfolio: null,
          },
        ],
        paymentProofs: [],
        postPhotos: [],
        providerDocs: [{ file_url: 'provider-docs/id.pdf' }],
      });

      await userService.deleteMe(providerViewer, { password: 'Password123!' });

      assert.equal(mockUserRepo.deleteAccount.mock.callCount(), 1);
      assert.equal(mockReviewsService.recomputeProviderRating.mock.callCount(), 0);
      assert.deepEqual(mockStorage.deleteFiles.mock.calls[1].arguments, [
        ['provider-docs/id.pdf'],
        STORAGE.VISIBILITY.PRIVATE,
      ]);
    });
  });

  describe('changeStatus', () => {
    it('throws 409 on invalid status transition (same status)', async () => {
      mockUserRepo.findById.mock.mockImplementationOnce(async () => ({
        u_id: 'client-1',
        status: UserStatus.SUSPENDED,
        admin: null,
        client: { u_id: 'client-1' },
      }));

      await assert.rejects(
        () => userService.changeStatus(superAdmin, 'client-1', { status: UserStatus.SUSPENDED }),
        (err) => err.statusCode === 409
      );
    });

    it('throws 409 when trying to deactivate the last active super admin', async () => {
      mockUserRepo.findById.mock.mockImplementationOnce(async () => ({
        u_id: 'admin-2',
        status: UserStatus.ACTIVE,
        admin: { role: ADMIN_ROLES.SUPER_ADMIN },
      }));
      mockUserRepo.countActiveSuperAdmins.mock.mockImplementationOnce(async () => 1);

      await assert.rejects(
        () => userService.changeStatus(superAdmin, 'admin-2', { status: UserStatus.SUSPENDED }),
        (err) => err.statusCode === 409 && /last active super admin/i.test(err.message)
      );
      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 0);
    });

    it('suspending revokes tokens and notifies in the same transaction', async () => {
      mockUserRepo.findById.mock.mockImplementationOnce(async () => ({
        u_id: 'client-1',
        status: UserStatus.ACTIVE,
        admin: null,
        client: { u_id: 'client-1' },
      }));
      mockUserRepo.updateStatus.mock.mockImplementationOnce(async () => ({
        u_id: 'client-1',
        status: UserStatus.SUSPENDED,
        admin: null,
        client: { u_id: 'client-1' },
        provider: null,
      }));
      mockAuthRepo.revokeAllUserTokens.mock.mockImplementationOnce(async () => ({ count: 2 }));
      mockNotifications.notify.mock.mockImplementationOnce(async () => ({}));

      const res = await userService.changeStatus(superAdmin, 'client-1', {
        status: UserStatus.SUSPENDED,
      });

      assert.equal(res.status, UserStatus.SUSPENDED);
      assert.equal(mockUserRepo.updateStatus.mock.calls[0].arguments[2], mockTx);
      assert.equal(mockAuthRepo.revokeAllUserTokens.mock.callCount(), 1);
      assert.equal(mockAuthRepo.revokeAllUserTokens.mock.calls[0].arguments[1], mockTx);
      assert.equal(mockNotifications.notify.mock.callCount(), 1);
      assert.equal(mockNotifications.notify.mock.calls[0].arguments[0].type, NotificationType.ACCOUNT_STATUS);
      assert.equal(mockNotifications.notify.mock.calls[0].arguments[1], mockTx);
    });

    it('reactivating to ACTIVE does not revoke tokens', async () => {
      mockUserRepo.findById.mock.mockImplementationOnce(async () => ({
        u_id: 'client-1',
        status: UserStatus.SUSPENDED,
        admin: null,
        client: { u_id: 'client-1' },
      }));
      mockUserRepo.updateStatus.mock.mockImplementationOnce(async () => ({
        u_id: 'client-1',
        status: UserStatus.ACTIVE,
        admin: null,
        client: { u_id: 'client-1' },
        provider: null,
      }));
      mockNotifications.notify.mock.mockImplementationOnce(async () => ({}));

      const res = await userService.changeStatus(superAdmin, 'client-1', {
        status: UserStatus.ACTIVE,
      });

      assert.equal(res.status, UserStatus.ACTIVE);
      assert.equal(mockAuthRepo.revokeAllUserTokens.mock.callCount(), 0);
      assert.equal(mockNotifications.notify.mock.callCount(), 1);
    });
  });
});
