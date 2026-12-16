import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationType, UserStatus } from '@prisma/client';
import { ADMIN_ROLES, ROLES } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockTx = { __tx: true };

const mockUserRepo = {
  findById: mock.fn(),
  list: mock.fn(),
  countActiveSuperAdmins: mock.fn(),
  updateProfile: mock.fn(),
  updateStatus: mock.fn(),
};

const mockAuthRepo = {
  publicUserSelect: {},
  findUserByEmailOrPhone: mock.fn(),
  revokeAllUserTokens: mock.fn(),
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

let userService;

before(async () => {
  mock.module('../../src/repositories/users.js', { exports: mockUserRepo });
  mock.module('../../src/repositories/auth.js', { exports: mockAuthRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/auth.js', { exports: mockAuthService });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });

  userService = await import('../../src/services/users.js');
});

describe('usersService', () => {
  const superAdmin = { u_id: 'admin-1', role: ROLES.ADMIN, adminRole: ADMIN_ROLES.SUPER_ADMIN };
  const clientViewer = { u_id: 'client-1', role: ROLES.CLIENT };

  beforeEach(() => {
    Object.values(mockUserRepo).forEach((fn) => fn.mock.resetCalls());
    mockAuthRepo.findUserByEmailOrPhone.mock.resetCalls();
    mockAuthRepo.revokeAllUserTokens.mock.resetCalls();
    mockAuthService.getMe.mock.resetCalls();
    mockNotifications.notify.mock.resetCalls();
    mockTransaction.runInTransaction.mock.resetCalls();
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
