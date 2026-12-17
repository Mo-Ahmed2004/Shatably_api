import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { UserStatus } from '@prisma/client';
import { ADMIN_ROLES, ROLES } from '../../src/utils/constants.js';
import { verifyPassword } from '../../src/utils/password.js';

process.env.NODE_ENV = 'test';

const { SUPER_ADMIN, MODERATOR } = ADMIN_ROLES;

const mockAdminRepo = {
  findActiveAdminById: mock.fn(),
  findById: mock.fn(),
  list: mock.fn(),
  createAdminUser: mock.fn(),
  updateRole: mock.fn(),
  deleteAdminUser: mock.fn(),
};
const mockUserRepo = { countActiveSuperAdmins: mock.fn() };
const mockAuthRepo = { findUserByEmailOrPhone: mock.fn() };

const childLogger = { debug: mock.fn(), info: mock.fn(), warn: mock.fn(), error: mock.fn() };
const mockLogger = { ...childLogger, child: () => childLogger };

let adminService;

before(async () => {
  mock.module('../../src/repositories/admins.js', { exports: mockAdminRepo });
  mock.module('../../src/repositories/users.js', { exports: mockUserRepo });
  mock.module('../../src/repositories/auth.js', { exports: mockAuthRepo });
  mock.module('../../src/utils/logger.js', { exports: { default: mockLogger } });

  adminService = await import('../../src/services/admins.js');
});

const viewer = { u_id: 'super-1', role: ROLES.ADMIN, adminRole: SUPER_ADMIN };
const PASSWORD = 'Password123!';

const makeAdmin = (role = MODERATOR, status = UserStatus.ACTIVE) => ({
  u_id: 'admin-2',
  role,
  user: {
    fname: 'Mona',
    lname: 'Adel',
    email: 'mona@example.com',
    phone_num: '01012345678',
    status,
    created_at: new Date('2026-12-01T00:00:00Z'),
  },
});

describe('adminsService', () => {
  beforeEach(() => {
    [mockAdminRepo, mockUserRepo, mockAuthRepo, childLogger].forEach((group) =>
      Object.values(group).forEach((fn) => fn.mock.resetCalls())
    );
    mockAuthRepo.findUserByEmailOrPhone.mock.mockImplementation(async () => null);
  });

  it('listAdmins flattens the account fields next to the role', async () => {
    mockAdminRepo.list.mock.mockImplementationOnce(async () => [makeAdmin()]);
    const { items } = await adminService.listAdmins();
    const { user, ...admin } = makeAdmin();
    assert.deepEqual(items, [{ ...admin, ...user }]);
  });

  describe('createAdmin', () => {
    const { user } = makeAdmin();
    const body = {
      fname: user.fname,
      lname: user.lname,
      email: user.email,
      phone_num: user.phone_num,
      city: 'Cairo',
      password: PASSWORD,
      role: MODERATOR,
    };

    it('stores a hashed password and never logs the password', async () => {
      mockAdminRepo.createAdminUser.mock.mockImplementationOnce(async () => makeAdmin());
      const admin = await adminService.createAdmin(viewer, body);

      const { userData, role } = mockAdminRepo.createAdminUser.mock.calls[0].arguments[0];
      assert.equal(role, MODERATOR);
      assert.equal('role' in userData, false);
      assert.notEqual(userData.password, PASSWORD);
      assert.equal(await verifyPassword(userData.password, PASSWORD), true);

      assert.equal(admin.u_id, 'admin-2');
      assert.equal(admin.role, MODERATOR);
      assert.equal('password' in admin, false);

      const [context] = childLogger.info.mock.calls[0].arguments;
      assert.deepEqual(context, { createdBy: 'super-1', adminId: 'admin-2', role: MODERATOR });
    });

    it('returns 409 for a duplicate email without creating anything', async () => {
      mockAuthRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => body);
      await assert.rejects(() => adminService.createAdmin(viewer, body), {
        statusCode: 409,
        message: 'An account with this email already exists',
      });
      assert.equal(mockAdminRepo.createAdminUser.mock.callCount(), 0);
    });
  });

  describe('changeAdminRole', () => {
    it('updates the role and logs who changed it', async () => {
      mockAdminRepo.findById.mock.mockImplementationOnce(async () => makeAdmin(MODERATOR));
      mockUserRepo.countActiveSuperAdmins.mock.mockImplementationOnce(async () => 1);
      mockAdminRepo.updateRole.mock.mockImplementationOnce(async () => makeAdmin(SUPER_ADMIN));

      const admin = await adminService.changeAdminRole(viewer, 'admin-2', { role: SUPER_ADMIN });

      assert.equal(admin.role, SUPER_ADMIN);
      assert.equal(admin.email, 'mona@example.com');
      const updateArgs = mockAdminRepo.updateRole.mock.calls[0].arguments;
      assert.deepEqual(updateArgs, ['admin-2', SUPER_ADMIN]);
      assert.deepEqual(childLogger.info.mock.calls[0].arguments[0], {
        changedBy: 'super-1',
        adminId: 'admin-2',
        from: MODERATOR,
        to: SUPER_ADMIN,
      });
    });

    it('returns 404 when the target is not an admin', async () => {
      mockAdminRepo.findById.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () => adminService.changeAdminRole(viewer, 'client-1', { role: MODERATOR }),
        { statusCode: 404, message: 'Admin not found' }
      );
    });

    it('returns 409 for the last active super admin without updating', async () => {
      mockAdminRepo.findById.mock.mockImplementationOnce(async () => makeAdmin(SUPER_ADMIN));
      mockUserRepo.countActiveSuperAdmins.mock.mockImplementationOnce(async () => 1);
      await assert.rejects(
        () => adminService.changeAdminRole(viewer, 'admin-2', { role: MODERATOR }),
        { statusCode: 409 }
      );
      assert.equal(mockAdminRepo.updateRole.mock.callCount(), 0);
    });
  });

  describe('deleteAdmin', () => {
    it('deletes a moderator and logs who deleted it', async () => {
      mockAdminRepo.findById.mock.mockImplementationOnce(async () => makeAdmin(MODERATOR));
      mockUserRepo.countActiveSuperAdmins.mock.mockImplementationOnce(async () => 1);
      mockAdminRepo.deleteAdminUser.mock.mockImplementationOnce(async () => ({}));

      await adminService.deleteAdmin(viewer, 'admin-2');

      assert.equal(mockAdminRepo.deleteAdminUser.mock.callCount(), 1);
      assert.deepEqual(mockAdminRepo.deleteAdminUser.mock.calls[0].arguments, ['admin-2']);
      assert.deepEqual(childLogger.info.mock.calls[0].arguments[0], {
        deletedBy: 'super-1',
        adminId: 'admin-2',
        role: MODERATOR,
      });
    });

    it('returns 404 when the target is not an admin', async () => {
      mockAdminRepo.findById.mock.mockImplementationOnce(async () => null);
      await assert.rejects(() => adminService.deleteAdmin(viewer, 'client-1'), {
        statusCode: 404,
        message: 'Admin not found',
      });
      assert.equal(mockAdminRepo.deleteAdminUser.mock.callCount(), 0);
    });

    it('returns 403 when trying to delete own admin account', async () => {
      mockAdminRepo.findById.mock.mockImplementationOnce(async () => ({
        ...makeAdmin(SUPER_ADMIN),
        u_id: 'super-1',
      }));
      mockUserRepo.countActiveSuperAdmins.mock.mockImplementationOnce(async () => 2);
      await assert.rejects(() => adminService.deleteAdmin(viewer, 'super-1'), {
        statusCode: 403,
      });
      assert.equal(mockAdminRepo.deleteAdminUser.mock.callCount(), 0);
    });

    it('returns 409 when trying to delete the last active super admin', async () => {
      mockAdminRepo.findById.mock.mockImplementationOnce(async () => makeAdmin(SUPER_ADMIN));
      mockUserRepo.countActiveSuperAdmins.mock.mockImplementationOnce(async () => 1);
      await assert.rejects(() => adminService.deleteAdmin(viewer, 'admin-2'), {
        statusCode: 409,
      });
      assert.equal(mockAdminRepo.deleteAdminUser.mock.callCount(), 0);
    });
  });
});
