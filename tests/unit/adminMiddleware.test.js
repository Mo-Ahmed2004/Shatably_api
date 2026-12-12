import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ROLES, ADMIN_ROLES } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockAdminService = {
  getActiveAdmin: mock.fn(),
};

let requireAdminRole;
let resolveMe;

before(async () => {
  mock.module('../../src/services/admins.js', { exports: mockAdminService });
  ({ requireAdminRole, resolveMe } = await import('../../src/middlewares/authMiddleware.js'));
});

describe('admin & resolveMe middlewares', () => {
  beforeEach(() => {
    mockAdminService.getActiveAdmin.mock.resetCalls();
  });

  describe('requireAdminRole', () => {
    it('returns 403 for a non-admin user without querying the DB', async () => {
      const req = { user: { u_id: 'u-1', role: ROLES.CLIENT } };
      let err;
      await requireAdminRole()(req, {}, (e) => {
        err = e;
      });

      assert.equal(err.statusCode, 403);
      assert.equal(err.message, 'You do not have permission to perform this action');
      assert.equal(mockAdminService.getActiveAdmin.mock.callCount(), 0);
    });

    it('returns 403 when admin row is missing or account is inactive', async () => {
      mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => null);
      const req = { user: { u_id: 'u-admin', role: ROLES.ADMIN } };
      let err;
      await requireAdminRole()(req, {}, (e) => {
        err = e;
      });

      assert.equal(err.statusCode, 403);
      assert.equal(err.message, 'You do not have permission to perform this action');
    });

    it('returns 403 when admin role does not match required roles', async () => {
      mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => ({
        u_id: 'u-mod',
        role: ADMIN_ROLES.MODERATOR,
      }));
      const req = { user: { u_id: 'u-mod', role: ROLES.ADMIN } };
      let err;
      await requireAdminRole(ADMIN_ROLES.SUPER_ADMIN)(req, {}, (e) => {
        err = e;
      });

      assert.equal(err.statusCode, 403);
      assert.equal(req.user.adminRole, ADMIN_ROLES.MODERATOR);
    });

    it('sets req.user.adminRole and calls next() when role matches', async () => {
      mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => ({
        u_id: 'u-super',
        role: ADMIN_ROLES.SUPER_ADMIN,
      }));
      const req = { user: { u_id: 'u-super', role: ROLES.ADMIN } };
      let err = 'not-called';
      await requireAdminRole(ADMIN_ROLES.SUPER_ADMIN)(req, {}, (e) => {
        err = e;
      });

      assert.equal(err, undefined);
      assert.equal(req.user.adminRole, ADMIN_ROLES.SUPER_ADMIN);
    });

    it('allows any active admin when no specific adminRoles are passed', async () => {
      mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => ({
        u_id: 'u-mod',
        role: ADMIN_ROLES.MODERATOR,
      }));
      const req = { user: { u_id: 'u-mod', role: ROLES.ADMIN } };
      let err = 'not-called';
      await requireAdminRole()(req, {}, (e) => {
        err = e;
      });

      assert.equal(err, undefined);
      assert.equal(req.user.adminRole, ADMIN_ROLES.MODERATOR);
    });
  });

  describe('resolveMe', () => {
    it('replaces the literal "me" with req.user.u_id', () => {
      const req = { params: { providerId: 'me' }, user: { u_id: 'u-123' } };
      let err = 'not-called';
      resolveMe('providerId')(req, {}, (e) => {
        err = e;
      });

      assert.equal(err, undefined);
      assert.equal(req.params.providerId, 'u-123');
    });

    it('leaves any other parameter value untouched', () => {
      const req = {
        params: { providerId: '3f2b8c1e-6a4d-4c3b-9e2f-1a2b3c4d5e6f' },
        user: { u_id: 'u-123' },
      };
      resolveMe('providerId')(req, {}, () => {});

      assert.equal(req.params.providerId, '3f2b8c1e-6a4d-4c3b-9e2f-1a2b3c4d5e6f');
    });
  });
});
