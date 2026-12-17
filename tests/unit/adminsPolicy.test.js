import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UserStatus } from '@prisma/client';
import { ADMIN_ROLES } from '../../src/utils/constants.js';
import { assertCanChangeAdminRole, assertCanDeleteAdmin } from '../../src/policies/admins.js';

const { SUPER_ADMIN, MODERATOR } = ADMIN_ROLES;
const admin = (role, status = UserStatus.ACTIVE) => ({ u_id: 'a-1', role, user: { status } });

describe('admins policy: assertCanChangeAdminRole', () => {
  it('blocks demoting the last active super admin (409)', () => {
    assert.throws(
      () => assertCanChangeAdminRole(admin(SUPER_ADMIN), MODERATOR, { activeSuperAdmins: 1 }),
      { statusCode: 409, message: 'Cannot demote the last active super admin' }
    );
  });

  it('allows the demotion when another active super admin exists', () => {
    assertCanChangeAdminRole(admin(SUPER_ADMIN), MODERATOR, { activeSuperAdmins: 2 });
  });

  it('allows demoting an inactive super admin, who is not part of the active count', () => {
    const suspended = admin(SUPER_ADMIN, UserStatus.SUSPENDED);
    assertCanChangeAdminRole(suspended, MODERATOR, { activeSuperAdmins: 1 });
  });

  it('allows promoting a moderator', () => {
    assertCanChangeAdminRole(admin(MODERATOR), SUPER_ADMIN, { activeSuperAdmins: 1 });
  });

  it('rejects a change to the same role (409)', () => {
    for (const role of [SUPER_ADMIN, MODERATOR]) {
      assert.throws(() => assertCanChangeAdminRole(admin(role), role, { activeSuperAdmins: 2 }), {
        statusCode: 409,
        message: `Admin already has role ${role}`,
      });
    }
  });
});

describe('admins policy: assertCanDeleteAdmin', () => {
  const viewer = { u_id: 'super-self' };

  it('blocks deleting own admin account (403)', () => {
    const selfTarget = { u_id: 'super-self', role: SUPER_ADMIN, user: { status: UserStatus.ACTIVE } };
    assert.throws(() => assertCanDeleteAdmin(viewer, selfTarget, { activeSuperAdmins: 2 }), {
      statusCode: 403,
      message: 'You cannot delete your own admin account',
    });
  });

  it('blocks deleting the last active super admin (409)', () => {
    assert.throws(() => assertCanDeleteAdmin(viewer, admin(SUPER_ADMIN), { activeSuperAdmins: 1 }), {
      statusCode: 409,
      message: 'Cannot delete the last active super admin',
    });
  });

  it('allows deleting a moderator, inactive super admin, or another active super admin', () => {
    assertCanDeleteAdmin(viewer, admin(MODERATOR), { activeSuperAdmins: 1 });
    assertCanDeleteAdmin(viewer, admin(SUPER_ADMIN, UserStatus.SUSPENDED), { activeSuperAdmins: 1 });
    assertCanDeleteAdmin(viewer, admin(SUPER_ADMIN), { activeSuperAdmins: 2 });
  });
});
