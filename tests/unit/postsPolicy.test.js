import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApplicationStatus, JobPostStatus, trade_types } from '@prisma/client';
import { ACTORS, RECOMMENDED_POSTS_LIMIT, ROLES } from '../../src/utils/constants.js';
import {
  relationToPost,
  canViewPost,
  postPermissions,
  postScopeFor,
  rankRecommended,
} from '../../src/policies/posts.js';

const owner = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const postWith = (status) => ({ post_id: 'post-1', posted_by: 'client-1', status });

const NO_PERMISSIONS = {
  canEdit: false,
  canInvite: false,
  canAddPhotos: false,
  canViewApplications: false,
  canApply: false,
  canWithdraw: false,
  allowedStatuses: [],
};

describe('postsPolicy', () => {
  describe('relationToPost', () => {
    it('maps each viewer to an actor', () => {
      const post = postWith(JobPostStatus.OPEN);
      assert.equal(relationToPost(owner, post), ACTORS.OWNER);
      assert.equal(relationToPost(otherClient, post), ACTORS.NONE);
      assert.equal(relationToPost(provider, post), ACTORS.PROVIDER);
      assert.equal(relationToPost(admin, post), ACTORS.ADMIN);
    });
  });

  describe('canViewPost', () => {
    it('lets owner and admin see every status', () => {
      for (const status of Object.values(JobPostStatus)) {
        assert.equal(canViewPost(owner, postWith(status)), true);
        assert.equal(canViewPost(admin, postWith(status)), true);
      }
    });

    it('hides every post from other clients', () => {
      for (const status of Object.values(JobPostStatus)) {
        assert.equal(canViewPost(otherClient, postWith(status)), false);
      }
    });

    it('shows OPEN posts to providers, and others only with an application or invitation', () => {
      assert.equal(canViewPost(provider, postWith(JobPostStatus.OPEN)), true);

      const cancelled = postWith(JobPostStatus.CANCELLED);
      assert.equal(canViewPost(provider, cancelled), false);
      assert.equal(canViewPost(provider, cancelled, { myApplication: null, myInvitation: null }), false);
      assert.equal(
        canViewPost(provider, cancelled, { myApplication: { status: ApplicationStatus.REJECTED } }),
        true
      );
      assert.equal(canViewPost(provider, cancelled, { myInvitation: { status: 'PENDING' } }), true);
    });
  });

  describe('postPermissions', () => {
    it('gives the owner edit / invite / photo rights only while OPEN', () => {
      assert.deepEqual(postPermissions(owner, postWith(JobPostStatus.OPEN)), {
        ...NO_PERMISSIONS,
        canEdit: true,
        canInvite: true,
        canAddPhotos: true,
        canViewApplications: true,
        allowedStatuses: [JobPostStatus.CANCELLED],
      });

      assert.deepEqual(postPermissions(owner, postWith(JobPostStatus.IN_PROGRESS)), {
        ...NO_PERMISSIONS,
        canViewApplications: true,
        allowedStatuses: [JobPostStatus.COMPLETED],
      });

      for (const status of [JobPostStatus.COMPLETED, JobPostStatus.CANCELLED, JobPostStatus.BANNED]) {
        assert.deepEqual(postPermissions(owner, postWith(status)), {
          ...NO_PERMISSIONS,
          canViewApplications: true,
        });
      }
    });

    it('blocks canEdit (but not invite) once an application is accepted', () => {
      const perms = postPermissions(owner, postWith(JobPostStatus.OPEN), { hasAccepted: true });
      assert.equal(perms.canEdit, false);
      assert.equal(perms.canInvite, true);
      assert.equal(perms.canAddPhotos, true);
    });

    it('gives admins view + moderation statuses per state', () => {
      const expected = {
        [JobPostStatus.OPEN]: [JobPostStatus.BANNED],
        [JobPostStatus.IN_PROGRESS]: [JobPostStatus.CANCELLED, JobPostStatus.BANNED],
        [JobPostStatus.BANNED]: [JobPostStatus.OPEN],
        [JobPostStatus.COMPLETED]: [],
        [JobPostStatus.CANCELLED]: [],
      };
      for (const [status, allowedStatuses] of Object.entries(expected)) {
        assert.deepEqual(postPermissions(admin, postWith(status)), {
          ...NO_PERMISSIONS,
          canViewApplications: true,
          allowedStatuses,
        });
      }
    });

    it('lets a verified provider apply to an OPEN post they have not applied to', () => {
      const open = postWith(JobPostStatus.OPEN);
      assert.deepEqual(postPermissions(provider, open, { providerVerified: true }), {
        ...NO_PERMISSIONS,
        canApply: true,
      });
      assert.equal(postPermissions(provider, open, { providerVerified: false }).canApply, false);
      assert.equal(
        postPermissions(provider, open, {
          providerVerified: true,
          myApplication: { status: ApplicationStatus.PENDING },
        }).canApply,
        false
      );

      for (const status of [
        JobPostStatus.IN_PROGRESS,
        JobPostStatus.COMPLETED,
        JobPostStatus.CANCELLED,
        JobPostStatus.BANNED,
      ]) {
        assert.equal(postPermissions(provider, postWith(status), { providerVerified: true }).canApply, false);
      }
    });

    it('lets a provider withdraw only a PENDING application', () => {
      const open = postWith(JobPostStatus.OPEN);
      assert.equal(
        postPermissions(provider, open, { myApplication: { status: ApplicationStatus.PENDING } }).canWithdraw,
        true
      );
      for (const status of [
        ApplicationStatus.ACCEPTED,
        ApplicationStatus.REJECTED,
        ApplicationStatus.WITHDRAWN,
      ]) {
        assert.equal(postPermissions(provider, open, { myApplication: { status } }).canWithdraw, false);
      }
      assert.equal(postPermissions(provider, open).canWithdraw, false);
    });

    it('gives other clients nothing', () => {
      assert.deepEqual(postPermissions(otherClient, postWith(JobPostStatus.OPEN)), NO_PERMISSIONS);
    });
  });

  describe('postScopeFor', () => {
    it('scopes clients to their own posts and providers to OPEN posts', () => {
      assert.deepEqual(postScopeFor(owner), { postedBy: 'client-1' });
      assert.deepEqual(postScopeFor(owner, { status: JobPostStatus.BANNED }), { postedBy: 'client-1' });
      assert.deepEqual(postScopeFor(provider), { statuses: [JobPostStatus.OPEN] });
      assert.deepEqual(postScopeFor(provider, { status: JobPostStatus.BANNED }), {
        statuses: [JobPostStatus.OPEN],
      });
    });

    it('lets only admins filter by status', () => {
      assert.deepEqual(postScopeFor(admin), {});
      assert.deepEqual(postScopeFor(admin, { status: JobPostStatus.BANNED }), {
        statuses: [JobPostStatus.BANNED],
      });
    });
  });

  describe('rankRecommended', () => {
    const makePost = (id, { trades, location = 'Alexandria', day = 1 }) => ({
      post_id: id,
      location,
      created_at: new Date(Date.UTC(2026, 11, day)),
      trades: trades.map((type) => ({ type, count: 1 })),
    });
    const me = { trades: [trade_types.PLUMBING, trade_types.ELECTRICAL], city: 'Cairo' };

    it('ranks the city bonus (+2) above an extra trade match (+1)', () => {
      const twoTrades = makePost('two-trades', {
        trades: [trade_types.PLUMBING, trade_types.ELECTRICAL],
        day: 5,
      });
      const sameCity = makePost('same-city', {
        trades: [trade_types.PLUMBING],
        location: 'Nasr City, CAIRO',
        day: 1,
      });
      const oneTrade = makePost('one-trade', { trades: [trade_types.PLUMBING], day: 9 });

      const ranked = rankRecommended([oneTrade, twoTrades, sameCity], me);
      assert.deepEqual(
        ranked.map((p) => p.post_id),
        ['same-city', 'two-trades', 'one-trade']
      );
    });

    it('breaks ties by newest first', () => {
      const older = makePost('older', { trades: [trade_types.PLUMBING], day: 1 });
      const newer = makePost('newer', { trades: [trade_types.ELECTRICAL], day: 2 });
      assert.deepEqual(
        rankRecommended([older, newer], me).map((p) => p.post_id),
        ['newer', 'older']
      );
    });

    it('ignores the city bonus when the provider has no city', () => {
      const a = makePost('a', { trades: [trade_types.PLUMBING], location: 'Cairo', day: 1 });
      const b = makePost('b', { trades: [trade_types.PLUMBING], day: 2 });
      assert.deepEqual(
        rankRecommended([a, b], { trades: me.trades, city: '' }).map((p) => p.post_id),
        ['b', 'a']
      );
    });

    it(`returns at most RECOMMENDED_POSTS_LIMIT (${RECOMMENDED_POSTS_LIMIT}) posts`, () => {
      const many = Array.from({ length: RECOMMENDED_POSTS_LIMIT + 5 }, (_, i) =>
        makePost(`p${i}`, { trades: [trade_types.PLUMBING], day: (i % 28) + 1 })
      );
      assert.equal(rankRecommended(many, me).length, RECOMMENDED_POSTS_LIMIT);
    });
  });
});
