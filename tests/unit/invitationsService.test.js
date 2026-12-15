import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { InvitationStatus, JobPostStatus, NotificationType } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockTx = { __tx: true };

const mockInvitationRepo = {
  findByPostAndProvider: mock.fn(),
  findById: mock.fn(),
  list: mock.fn(),
  create: mock.fn(),
  updateStatusGuarded: mock.fn(),
  deleteIfPending: mock.fn(),
};

const mockApplicationRepo = {
  findByPostAndProvider: mock.fn(),
};

const mockPostRepo = {
  findById: mock.fn(),
};

const mockProviderRepo = {
  isVerified: mock.fn(),
};

const mockNotifications = {
  notify: mock.fn(async () => ({})),
  notifyMany: mock.fn(async () => []),
};

const mockTransaction = {
  runInTransaction: mock.fn(async (work) => work(mockTx)),
};

let invitationService;

before(async () => {
  mock.module('../../src/repositories/invitations.js', { exports: mockInvitationRepo });
  mock.module('../../src/repositories/applications.js', { exports: mockApplicationRepo });
  mock.module('../../src/repositories/posts.js', { exports: mockPostRepo });
  mock.module('../../src/repositories/providers.js', { exports: mockProviderRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });

  invitationService = await import('../../src/services/invitations.js');
});

const owner = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const invitee = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-9', role: ROLES.PROVIDER };

const makePost = (status = JobPostStatus.OPEN) => ({
  post_id: 'post-1',
  posted_by: 'client-1',
  title: 'Fix kitchen',
  status,
});

const makeInv = (overrides = {}) => ({
  inv_id: 'inv-1',
  post_id: 'post-1',
  provider_id: 'prov-1',
  noti_id: null,
  message: null,
  status: InvitationStatus.PENDING,
  jobPost: {
    post_id: 'post-1',
    title: 'Fix kitchen',
    status: JobPostStatus.OPEN,
    posted_by: 'client-1',
    client: { user: { u_id: 'client-1', fname: 'Ahmed', lname: 'Ali' } },
  },
  provider: {
    u_id: 'prov-1',
    avg_rating: '4.50',
    user: { fname: 'Mona', lname: 'Hassan', city: 'Giza' },
    worker: null,
    contractingCompany: { name: 'BuildCo' },
  },
  ...overrides,
});

const allMocks = [
  mockInvitationRepo,
  mockApplicationRepo,
  mockPostRepo,
  mockProviderRepo,
  mockNotifications,
  mockTransaction,
];

describe('invitationsService', () => {
  beforeEach(() => {
    allMocks.forEach((group) => Object.values(group).forEach((fn) => fn.mock.resetCalls()));
  });

  describe('invite', () => {
    const body = { provider_id: 'prov-1', message: 'Join us' };

    const arrangeInvite = ({ post = makePost(), verified = true, applied = null, invited = null } = {}) => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => post);
      mockProviderRepo.isVerified.mock.mockImplementationOnce(async () => verified);
      mockApplicationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => applied);
      mockInvitationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => invited);
    };

    it('hides other clients\' posts (404 Post)', async () => {
      arrangeInvite();
      await assert.rejects(
        () => invitationService.invite(otherClient, 'post-1', body),
        (err) => err.statusCode === 404 && err.message === 'Post not found'
      );
    });

    it('returns 409 on a non-OPEN post', async () => {
      arrangeInvite({ post: makePost(JobPostStatus.IN_PROGRESS) });
      await assert.rejects(
        () => invitationService.invite(owner, 'post-1', body),
        (err) => err.statusCode === 409 && err.message === 'Invitations can only be sent for open posts'
      );
    });

    it('treats an unverified provider as not found (404 Provider)', async () => {
      arrangeInvite({ verified: false });
      await assert.rejects(
        () => invitationService.invite(owner, 'post-1', body),
        (err) => err.statusCode === 404 && err.message === 'Provider not found'
      );
      assert.equal(mockInvitationRepo.create.mock.callCount(), 0);
    });

    it('returns 409 when the provider already applied or was already invited', async () => {
      arrangeInvite({ applied: { app_id: 'app-1' } });
      await assert.rejects(
        () => invitationService.invite(owner, 'post-1', body),
        (err) => err.statusCode === 409 && err.message === 'This provider has already applied to this post'
      );

      arrangeInvite({ invited: makeInv({ status: InvitationStatus.DECLINED }) });
      await assert.rejects(
        () => invitationService.invite(owner, 'post-1', body),
        (err) => err.statusCode === 409 && err.message === 'This provider has already been invited to this post'
      );
    });

    it('creates the invitation and notifies the provider in one transaction', async () => {
      arrangeInvite();
      mockInvitationRepo.create.mock.mockImplementationOnce(async () => makeInv({ message: 'Join us' }));

      const invitation = await invitationService.invite(owner, 'post-1', body);

      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 1);
      assert.deepEqual(mockInvitationRepo.create.mock.calls[0].arguments, [
        { post_id: 'post-1', provider_id: 'prov-1', message: 'Join us' },
        mockTx,
      ]);
      const [note, tx] = mockNotifications.notify.mock.calls[0].arguments;
      assert.equal(tx, mockTx);
      assert.equal(note.recipientId, 'prov-1');
      assert.equal(note.type, NotificationType.NEW_INVITATION);
      assert.deepEqual(note.attachTo, { model: 'jobInvitation', id: 'inv-1' });

      assert.equal(invitation.permissions.canCancel, true);
      assert.equal(invitation.provider.provider_type, 'contracting_company');
      assert.equal(invitation.provider.company_name, 'BuildCo');
      assert.deepEqual(invitation.jobPost.client, { u_id: 'client-1', fname: 'Ahmed', lname: 'Ali' });
      assert.equal('noti_id' in invitation, false);
    });
  });

  describe('decline', () => {
    it('declines, notifies the client with the reason, inside one transaction', async () => {
      mockInvitationRepo.findById.mock.mockImplementationOnce(async () => makeInv(), 0);
      mockInvitationRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => 1);
      mockInvitationRepo.findById.mock.mockImplementationOnce(
        async () => makeInv({ status: InvitationStatus.DECLINED }),
        1
      );

      const inv = await invitationService.decline(invitee, 'inv-1', {
        status: InvitationStatus.DECLINED,
        reason: 'Fully booked',
      });

      assert.deepEqual(mockInvitationRepo.updateStatusGuarded.mock.calls[0].arguments, [
        'inv-1',
        InvitationStatus.PENDING,
        InvitationStatus.DECLINED,
        mockTx,
      ]);
      const [note, tx] = mockNotifications.notify.mock.calls[0].arguments;
      assert.equal(tx, mockTx);
      assert.equal(note.recipientId, 'client-1');
      assert.equal(note.type, NotificationType.INVITATION_STATUS);
      assert.match(note.message, /Mona Hassan declined .*: Fully booked/);
      assert.equal(inv.status, InvitationStatus.DECLINED);
      assert.equal(inv.permissions.canDecline, false);
    });

    it('declining twice returns 409 "Already DECLINED"', async () => {
      mockInvitationRepo.findById.mock.mockImplementationOnce(async () =>
        makeInv({ status: InvitationStatus.DECLINED })
      );
      await assert.rejects(
        () => invitationService.decline(invitee, 'inv-1', { status: InvitationStatus.DECLINED }),
        (err) => err.statusCode === 409 && err.message === 'Already DECLINED'
      );
    });

    it('cannot accept through this endpoint (403: accepting = applying)', async () => {
      mockInvitationRepo.findById.mock.mockImplementationOnce(async () => makeInv());
      await assert.rejects(
        () => invitationService.decline(invitee, 'inv-1', { status: InvitationStatus.ACCEPTED }),
        (err) => err.statusCode === 403
      );
    });

    it('hides the invitation from other providers (404)', async () => {
      mockInvitationRepo.findById.mock.mockImplementationOnce(async () => makeInv());
      await assert.rejects(
        () => invitationService.decline(otherProvider, 'inv-1', { status: InvitationStatus.DECLINED }),
        (err) => err.statusCode === 404 && err.message === 'Invitation not found'
      );
    });

    it('returns 409 when the guarded update changes nothing', async () => {
      mockInvitationRepo.findById.mock.mockImplementationOnce(async () => makeInv());
      mockInvitationRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => 0);
      await assert.rejects(
        () => invitationService.decline(invitee, 'inv-1', { status: InvitationStatus.DECLINED }),
        (err) => err.statusCode === 409 && /changed by someone else/.test(err.message)
      );
      assert.equal(mockNotifications.notify.mock.callCount(), 0);
    });
  });

  describe('cancel', () => {
    it('deletes a pending invitation for the owner', async () => {
      mockInvitationRepo.findById.mock.mockImplementationOnce(async () => makeInv());
      mockInvitationRepo.deleteIfPending.mock.mockImplementationOnce(async () => 1);

      await invitationService.cancel(owner, 'inv-1');
      assert.deepEqual(mockInvitationRepo.deleteIfPending.mock.calls[0].arguments, ['inv-1']);
    });

    it('returns 409 for a non-pending invitation', async () => {
      mockInvitationRepo.findById.mock.mockImplementationOnce(async () =>
        makeInv({ status: InvitationStatus.ACCEPTED })
      );
      mockInvitationRepo.deleteIfPending.mock.mockImplementationOnce(async () => 0);
      await assert.rejects(
        () => invitationService.cancel(owner, 'inv-1'),
        (err) => err.statusCode === 409 && err.message === 'Only pending invitations can be cancelled'
      );
    });

    it('hides invitations of other clients (404)', async () => {
      mockInvitationRepo.findById.mock.mockImplementationOnce(async () => makeInv());
      await assert.rejects(
        () => invitationService.cancel(otherClient, 'inv-1'),
        (err) => err.statusCode === 404
      );
      assert.equal(mockInvitationRepo.deleteIfPending.mock.callCount(), 0);
    });
  });

  describe('listInvitations', () => {
    it('lets the client scope win and attaches permissions', async () => {
      mockInvitationRepo.list.mock.mockImplementationOnce(async () => ({ items: [makeInv()], total: 1 }));

      const res = await invitationService.listInvitations(owner, { page: 1, limit: 20, postedBy: 'client-9' });

      assert.equal(mockInvitationRepo.list.mock.calls[0].arguments[0].postedBy, 'client-1');
      assert.equal(res.items[0].permissions.canCancel, true);
      assert.deepEqual(res.meta, { page: 1, limit: 20, total: 1, pages: 1 });
    });
  });
});
