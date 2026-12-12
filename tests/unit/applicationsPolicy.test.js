import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApplicationStatus, JobPostStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../../src/utils/constants.js';
import {
  relationToApplication,
  canViewApplication,
  applicationPermissions,
  applicationScopeFor,
} from '../../src/policies/applications.js';

const owner = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const applicant = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-2', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makeApp = (status = ApplicationStatus.PENDING, postStatus = JobPostStatus.OPEN) => ({
  app_id: 'app-1',
  provider_id: 'prov-1',
  status,
  jobPost: { post_id: 'post-1', posted_by: 'client-1', status: postStatus },
});

const NONE = { canAccept: false, canDecline: false, canWithdraw: false, canEdit: false };

describe('applicationsPolicy', () => {
  it('maps every viewer to a relation, and only related viewers can see the application', () => {
    const app = makeApp();
    const expected = [
      [owner, ACTORS.OWNER, true],
      [otherClient, ACTORS.NONE, false],
      [applicant, ACTORS.APPLICANT, true],
      [otherProvider, ACTORS.NONE, false],
      [admin, ACTORS.ADMIN, true],
    ];
    for (const [viewer, rel, visible] of expected) {
      assert.equal(relationToApplication(viewer, app), rel);
      assert.equal(canViewApplication(viewer, app), visible);
    }
  });

  it('lets the owner and admins accept / decline a PENDING application on OPEN or IN_PROGRESS posts', () => {
    for (const postStatus of [JobPostStatus.OPEN, JobPostStatus.IN_PROGRESS]) {
      for (const viewer of [owner, admin]) {
        assert.deepEqual(applicationPermissions(viewer, makeApp(ApplicationStatus.PENDING, postStatus)), {
          ...NONE,
          canAccept: true,
          canDecline: true,
        });
      }
    }
  });

  it('turns canAccept / canDecline off on closed posts', () => {
    for (const postStatus of [JobPostStatus.CANCELLED, JobPostStatus.COMPLETED, JobPostStatus.BANNED]) {
      assert.deepEqual(applicationPermissions(owner, makeApp(ApplicationStatus.PENDING, postStatus)), NONE);
      assert.deepEqual(applicationPermissions(admin, makeApp(ApplicationStatus.PENDING, postStatus)), NONE);
    }
  });

  it('turns every action off once the application is no longer PENDING', () => {
    for (const status of [ApplicationStatus.ACCEPTED, ApplicationStatus.REJECTED, ApplicationStatus.WITHDRAWN]) {
      for (const viewer of [owner, admin, applicant]) {
        assert.deepEqual(applicationPermissions(viewer, makeApp(status)), NONE);
      }
    }
  });

  it('lets only the applicant withdraw / edit a PENDING application, never accept it', () => {
    assert.deepEqual(applicationPermissions(applicant, makeApp()), {
      ...NONE,
      canWithdraw: true,
      canEdit: true,
    });
    // withdrawing does not depend on the post status
    assert.equal(
      applicationPermissions(applicant, makeApp(ApplicationStatus.PENDING, JobPostStatus.IN_PROGRESS)).canWithdraw,
      true
    );
    assert.deepEqual(applicationPermissions(otherProvider, makeApp()), NONE);
    assert.deepEqual(applicationPermissions(otherClient, makeApp()), NONE);
  });

  it('scopes lists per role', () => {
    assert.deepEqual(applicationScopeFor(applicant), { providerId: 'prov-1' });
    assert.deepEqual(applicationScopeFor(owner), { postedBy: 'client-1' });
    assert.deepEqual(applicationScopeFor(admin), {});
  });
});
