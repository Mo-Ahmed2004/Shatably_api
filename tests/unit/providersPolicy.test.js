import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderDocStatus, UserStatus } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';
import {
  relationToProvider,
  canViewProvider,
  canSeeContact,
  canViewDocs,
  providerPermissions,
  providerScopeFor,
} from '../../src/policies/providers.js';

describe('providersPolicy', () => {
  const providerViewer = { u_id: 'prov-1', role: ROLES.PROVIDER };
  const otherProviderViewer = { u_id: 'prov-2', role: ROLES.PROVIDER };
  const clientViewer = { u_id: 'client-1', role: ROLES.CLIENT };
  const adminViewer = { u_id: 'admin-1', role: ROLES.ADMIN };

  const approvedActive = {
    u_id: 'prov-1',
    doc_status: ProviderDocStatus.APPROVED,
    user: { u_id: 'prov-1', status: UserStatus.ACTIVE },
  };
  const pendingActive = {
    u_id: 'prov-1',
    doc_status: ProviderDocStatus.PENDING,
    user: { u_id: 'prov-1', status: UserStatus.ACTIVE },
  };
  const approvedSuspended = {
    u_id: 'prov-1',
    doc_status: ProviderDocStatus.APPROVED,
    user: { u_id: 'prov-1', status: UserStatus.SUSPENDED },
  };

  it('computes relationToProvider accurately', () => {
    assert.equal(relationToProvider(providerViewer, approvedActive), 'self');
    assert.equal(relationToProvider(adminViewer, approvedActive), 'admin');
    assert.equal(relationToProvider(clientViewer, approvedActive), 'client');
    assert.equal(relationToProvider(otherProviderViewer, approvedActive), 'provider');
  });

  it('hides unverified and suspended providers from non-self, non-admin viewers', () => {
    assert.equal(canViewProvider(clientViewer, approvedActive), true);
    assert.equal(canViewProvider(otherProviderViewer, approvedActive), true);

    assert.equal(canViewProvider(clientViewer, pendingActive), false);
    assert.equal(canViewProvider(otherProviderViewer, pendingActive), false);
    assert.equal(canViewProvider(providerViewer, pendingActive), true);
    assert.equal(canViewProvider(adminViewer, pendingActive), true);

    assert.equal(canViewProvider(clientViewer, approvedSuspended), false);
    assert.equal(canViewProvider(otherProviderViewer, approvedSuspended), false);
    assert.equal(canViewProvider(providerViewer, approvedSuspended), true);
    assert.equal(canViewProvider(adminViewer, approvedSuspended), true);
  });

  it('enforces canSeeContact matrix', () => {
    assert.equal(canSeeContact(providerViewer, approvedActive), true);
    assert.equal(canSeeContact(adminViewer, approvedActive), true);
    assert.equal(canSeeContact(clientViewer, approvedActive), false);
    assert.equal(canSeeContact(clientViewer, approvedActive, { hasContract: false }), false);
    assert.equal(canSeeContact(clientViewer, approvedActive, { hasContract: true }), true);
    assert.equal(canSeeContact(otherProviderViewer, approvedActive, { hasContract: true }), false);
  });

  it('restricts canViewDocs and providerPermissions.canViewDocs to admins only', () => {
    assert.equal(canViewDocs(adminViewer), true);
    assert.equal(canViewDocs(providerViewer), false);
    assert.equal(canViewDocs(otherProviderViewer), false);
    assert.equal(canViewDocs(clientViewer), false);

    assert.deepEqual(providerPermissions(providerViewer, approvedActive), {
      canEdit: true,
      canVerify: false,
      canViewDocs: false,
      canInvite: false,
      canChat: false,
    });
    assert.deepEqual(providerPermissions(adminViewer, approvedActive), {
      canEdit: false,
      canVerify: true,
      canViewDocs: true,
      canInvite: false,
      canChat: false,
    });
    assert.deepEqual(providerPermissions(clientViewer, approvedActive), {
      canEdit: false,
      canVerify: false,
      canViewDocs: false,
      canInvite: false,
      canChat: true,
    });
    assert.equal(providerPermissions(clientViewer, pendingActive).canChat, false);
    assert.equal(providerPermissions(clientViewer, approvedSuspended).canChat, false);
    assert.equal(providerPermissions(otherProviderViewer, approvedActive).canChat, false);
  });

  it('returns empty scope for admin and onlyVisible override for non-admins', () => {
    assert.deepEqual(providerScopeFor(adminViewer), {});
    assert.deepEqual(providerScopeFor(clientViewer), { onlyVisible: true });
    assert.deepEqual(providerScopeFor(providerViewer), { onlyVisible: true });
  });
});
