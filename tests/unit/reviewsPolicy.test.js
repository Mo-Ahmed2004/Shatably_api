import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ContractStatus, ReviewStatus } from '@prisma/client';
import { ACTORS, ROLES } from '../../src/utils/constants.js';
import {
  relationToReview,
  canViewReview,
  reviewScopeFor,
  reviewPermissions,
  canReviewContract,
} from '../../src/policies/reviews.js';

const client = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-2', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makeContract = (status = ContractStatus.COMPLETED) => ({
  c_id: 'contract-1',
  status,
  application: { provider_id: provider.u_id, jobPost: { posted_by: client.u_id } },
});

const makeReview = (status = ReviewStatus.PUBLISHED) => ({
  r_id: 'review-1',
  status,
  contract: makeContract(),
});

describe('reviewsPolicy', () => {
  it('relationToReview identifies admin, author, subject and public viewers', () => {
    const review = makeReview();
    assert.equal(relationToReview(admin, review), ACTORS.ADMIN);
    assert.equal(relationToReview(client, review), ACTORS.AUTHOR);
    assert.equal(relationToReview(provider, review), ACTORS.SUBJECT);
    assert.equal(relationToReview(otherClient, review), ACTORS.PUBLIC);
    assert.equal(relationToReview(otherProvider, review), ACTORS.PUBLIC);
  });

  describe('canViewReview', () => {
    it('shows PUBLISHED reviews to everyone', () => {
      for (const viewer of [client, otherClient, provider, otherProvider, admin]) {
        assert.equal(canViewReview(viewer, makeReview()), true);
      }
    });

    it('shows UNPUBLISHED reviews to the author and admins only', () => {
      const hidden = makeReview(ReviewStatus.UNPUBLISHED);
      for (const viewer of [client, admin]) assert.equal(canViewReview(viewer, hidden), true);
      for (const viewer of [provider, otherClient, otherProvider]) {
        assert.equal(canViewReview(viewer, hidden), false);
      }
    });
  });

  it('reviewScopeFor forces PUBLISHED for non-admins, overriding the query', () => {
    const query = { status: ReviewStatus.UNPUBLISHED };
    for (const viewer of [client, provider, undefined]) {
      assert.equal({ ...query, ...reviewScopeFor(viewer) }.status, ReviewStatus.PUBLISHED);
    }
    assert.equal({ ...query, ...reviewScopeFor(admin) }.status, ReviewStatus.UNPUBLISHED);
  });

  it('reviewPermissions lets the author edit and admins toggle the status', () => {
    const published = makeReview();
    assert.deepEqual(reviewPermissions(client, published), { canEdit: true, allowedStatuses: [] });
    assert.deepEqual(reviewPermissions(admin, published), {
      canEdit: false,
      allowedStatuses: [ReviewStatus.UNPUBLISHED],
    });
    assert.deepEqual(reviewPermissions(admin, makeReview(ReviewStatus.UNPUBLISHED)), {
      canEdit: false,
      allowedStatuses: [ReviewStatus.PUBLISHED],
    });
    for (const viewer of [provider, otherClient, otherProvider]) {
      assert.deepEqual(reviewPermissions(viewer, published), { canEdit: false, allowedStatuses: [] });
    }
  });

  describe('canReviewContract', () => {
    it('is true only for the contract client on a COMPLETED, unreviewed contract', () => {
      const ctx = { existingReview: null };
      assert.equal(canReviewContract(client, makeContract(), ctx), true);
      for (const viewer of [otherClient, provider, otherProvider, admin]) {
        assert.equal(canReviewContract(viewer, makeContract(), ctx), false);
      }
    });

    it('is false when the contract is not completed or already reviewed', () => {
      for (const status of [ContractStatus.ACTIVE, ContractStatus.TERMINATED]) {
        assert.equal(canReviewContract(client, makeContract(status), { existingReview: null }), false);
      }
      const reviewed = { existingReview: { r_id: 'review-1' } };
      assert.equal(canReviewContract(client, makeContract(), reviewed), false);
    });
  });
});
