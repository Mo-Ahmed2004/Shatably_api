import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROLES, ADMIN_ROLES } from '../../src/utils/constants.js';
import {
  relationToUser,
  assertCanChangeUserStatus,
  userScopeFor,
} from '../../src/policies/users.js';

describe('usersPolicy', () => {
  const superAdmin = { u_id: 'admin-super', role: ROLES.ADMIN, adminRole: ADMIN_ROLES.SUPER_ADMIN };
  const moderator = { u_id: 'admin-mod', role: ROLES.ADMIN, adminRole: ADMIN_ROLES.MODERATOR };
  const client = { u_id: 'client-1', role: ROLES.CLIENT };

  const targetClient = { u_id: 'client-1', admin: null, client: { u_id: 'client-1' } };
  const targetModerator = { u_id: 'admin-mod', admin: { role: ADMIN_ROLES.MODERATOR } };
  const targetSuperAdmin = { u_id: 'admin-super', admin: { role: ADMIN_ROLES.SUPER_ADMIN } };

  it('computes relationToUser for self, admin, and none', () => {
    assert.equal(relationToUser(client, targetClient), 'self');
    assert.equal(relationToUser(moderator, targetClient), 'admin');
    assert.equal(relationToUser(client, targetModerator), 'none');
  });

  it('blocks self status change with 403', () => {
    assert.throws(
      () => assertCanChangeUserStatus(superAdmin, targetSuperAdmin),
      (err) => err.statusCode === 403 && /own account status/i.test(err.message)
    );
  });

  it('blocks moderator changing an admin status with 403', () => {
    assert.throws(
      () => assertCanChangeUserStatus(moderator, targetSuperAdmin),
      (err) => err.statusCode === 403 && /super admins/i.test(err.message)
    );
  });

  it('allows super admin to change a moderator and moderator to change a client', () => {
    assert.doesNotThrow(() => assertCanChangeUserStatus(superAdmin, targetModerator));
    assert.doesNotThrow(() => assertCanChangeUserStatus(moderator, targetClient));
  });

  it('scopes user listing to exclude the requesting admin account', () => {
    assert.deepEqual(userScopeFor(superAdmin), { excludeUserId: 'admin-super' });
    assert.deepEqual(userScopeFor(moderator), { excludeUserId: 'admin-mod' });
  });
});
