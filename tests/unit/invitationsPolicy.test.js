import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InvitationStatus, JobPostStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../../src/utils/constants.js';
import {
  relationToInvitation,
  canViewInvitation,
  invitationPermissions,
  invitationScopeFor,
} from '../../src/policies/invitations.js';

const owner = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const invitee = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-2', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makeInv = (status = InvitationStatus.PENDING, postStatus = JobPostStatus.OPEN) => ({
  inv_id: 'inv-1',
  provider_id: 'prov-1',
  status,
  jobPost: { post_id: 'post-1', posted_by: 'client-1', status: postStatus },
});

const NONE = { canDecline: false, canCancel: false, canApply: false };

describe('invitationsPolicy', () => {
  it('maps owner / invitee / admin / none and hides the invitation from unrelated viewers', () => {
    const inv = makeInv();
    const expected = [
      [owner, ACTORS.OWNER, true],
      [otherClient, ACTORS.NONE, false],
      [invitee, ACTORS.INVITEE, true],
      [otherProvider, ACTORS.NONE, false],
      [admin, ACTORS.ADMIN, true],
    ];
    for (const [viewer, rel, visible] of expected) {
      assert.equal(relationToInvitation(viewer, inv), rel);
      assert.equal(canViewInvitation(viewer, inv), visible);
    }
  });

  it('gives the invitee decline + apply and the owner cancel, only while PENDING', () => {
    assert.deepEqual(invitationPermissions(invitee, makeInv()), {
      ...NONE,
      canDecline: true,
      canApply: true,
    });
    assert.deepEqual(invitationPermissions(owner, makeInv()), { ...NONE, canCancel: true });
    assert.deepEqual(invitationPermissions(admin, makeInv()), NONE);

    for (const status of [InvitationStatus.ACCEPTED, InvitationStatus.DECLINED]) {
      assert.deepEqual(invitationPermissions(invitee, makeInv(status)), NONE);
      assert.deepEqual(invitationPermissions(owner, makeInv(status)), NONE);
    }
  });

  it('turns canApply off once the post stops accepting applications', () => {
    const inProgress = invitationPermissions(invitee, makeInv(InvitationStatus.PENDING, JobPostStatus.IN_PROGRESS));
    assert.equal(inProgress.canApply, false);
    assert.equal(inProgress.canDecline, true);
  });

  it('scopes lists per role', () => {
    assert.deepEqual(invitationScopeFor(invitee), { providerId: 'prov-1' });
    assert.deepEqual(invitationScopeFor(owner), { postedBy: 'client-1' });
    assert.deepEqual(invitationScopeFor(admin), {});
  });
});
