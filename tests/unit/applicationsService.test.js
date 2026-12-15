import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApplicationStatus,
  InvitationStatus,
  JobPostStatus,
  NotificationType,
} from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockTx = { __tx: true };

const mockApplicationRepo = {
  findByPostAndProvider: mock.fn(),
  findWithPost: mock.fn(),
  list: mock.fn(),
  create: mock.fn(),
  updateWithMilestones: mock.fn(),
  updateStatusGuarded: mock.fn(),
  rejectPendingForPost: mock.fn(),
};

const mockInvitationRepo = {
  findByPostAndProvider: mock.fn(),
  markAcceptedIfPending: mock.fn(),
};

const mockPostRepo = {
  findById: mock.fn(),
  updateStatusGuarded: mock.fn(),
};

const mockProviderRepo = {
  isVerified: mock.fn(),
};

const mockContractRepo = {
  create: mock.fn(async () => ({ c_id: 'contract-1', app_id: 'app-1' })),
};

const mockNotifications = {
  notify: mock.fn(async () => ({})),
  notifyMany: mock.fn(async () => []),
};

const mockTransaction = {
  runInTransaction: mock.fn(async (work) => work(mockTx)),
};

let applicationService;

before(async () => {
  mock.module('../../src/repositories/applications.js', { exports: mockApplicationRepo });
  mock.module('../../src/repositories/invitations.js', { exports: mockInvitationRepo });
  mock.module('../../src/repositories/posts.js', { exports: mockPostRepo });
  mock.module('../../src/repositories/providers.js', { exports: mockProviderRepo });
  mock.module('../../src/repositories/contracts.js', { exports: mockContractRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });

  applicationService = await import('../../src/services/applications.js');
});

const owner = { u_id: 'client-1', role: ROLES.CLIENT };
const applicant = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-9', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makePost = (status = JobPostStatus.OPEN) => ({
  post_id: 'post-1',
  posted_by: 'client-1',
  title: 'Fix kitchen',
  status,
});

const makeApp = (overrides = {}) => ({
  app_id: 'app-1',
  post_id: 'post-1',
  provider_id: 'prov-1',
  noti_id: null,
  bid: '1500',
  message: null,
  start_date: new Date('2027-01-10'),
  duration: '3 weeks',
  status: ApplicationStatus.PENDING,
  jobPost: { post_id: 'post-1', title: 'Fix kitchen', status: JobPostStatus.OPEN, posted_by: 'client-1' },
  provider: {
    u_id: 'prov-1',
    avg_rating: null,
    user: { fname: 'Mona', lname: 'Hassan', city: 'Giza' },
    worker: { provider_id: 'prov-1' },
    contractingCompany: null,
  },
  milestones: [
    { m_id: 'm1', title: 'Pipes', amount: '1000', due_date: new Date('2027-01-15') },
    { m_id: 'm2', title: 'Finish', amount: '500', due_date: new Date('2027-01-25') },
  ],
  contract: null,
  ...overrides,
});

const applyBody = {
  bid: 1500,
  start_date: new Date('2027-01-10'),
  duration: '3 weeks',
  milestones: [
    { title: 'Pipes', amount: 1000, due_date: new Date('2027-01-15') },
    { title: 'Finish', amount: 500, due_date: new Date('2027-01-25') },
  ],
};

const allMocks = [
  mockApplicationRepo,
  mockInvitationRepo,
  mockPostRepo,
  mockProviderRepo,
  mockContractRepo,
  mockNotifications,
  mockTransaction,
];

// Arrange `apply` lookups: post, existing application / invitation, verification
const arrangeApply = ({ post = makePost(), myApplication = null, myInvitation = null, verified = true } = {}) => {
  mockPostRepo.findById.mock.mockImplementationOnce(async () => post);
  mockApplicationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => myApplication);
  mockInvitationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => myInvitation);
  mockProviderRepo.isVerified.mock.mockImplementationOnce(async () => verified);
};

describe('applicationsService', () => {
  beforeEach(() => {
    allMocks.forEach((group) => Object.values(group).forEach((fn) => fn.mock.resetCalls()));
  });

  describe('apply', () => {
    it('rejects an unverified provider with 403', async () => {
      arrangeApply({ verified: false });
      await assert.rejects(
        () => applicationService.apply(applicant, 'post-1', applyBody),
        (err) => err.statusCode === 403 && err.message === 'Your account must be verified before you can apply'
      );
      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 0);
    });

    it('returns 409 when the post is not OPEN (provider can still see it through an invitation)', async () => {
      arrangeApply({
        post: makePost(JobPostStatus.IN_PROGRESS),
        myInvitation: { inv_id: 'inv-1', status: InvitationStatus.PENDING },
      });
      await assert.rejects(
        () => applicationService.apply(applicant, 'post-1', applyBody),
        (err) => err.statusCode === 409 && err.message === 'This post is no longer accepting applications'
      );
    });

    it('returns 404 for a closed post the provider has no relation to', async () => {
      arrangeApply({ post: makePost(JobPostStatus.CANCELLED) });
      await assert.rejects(
        () => applicationService.apply(applicant, 'post-1', applyBody),
        (err) => err.statusCode === 404
      );
    });

    it('returns 409 on a duplicate application', async () => {
      arrangeApply({ myApplication: makeApp() });
      await assert.rejects(
        () => applicationService.apply(applicant, 'post-1', applyBody),
        (err) => err.statusCode === 409 && err.message === 'You have already applied to this post'
      );
    });

    it('accepts a pending invitation in the SAME transaction and notifies the owner twice', async () => {
      arrangeApply({ myInvitation: { inv_id: 'inv-1', status: InvitationStatus.PENDING } });
      mockApplicationRepo.create.mock.mockImplementationOnce(async () => makeApp());
      mockInvitationRepo.markAcceptedIfPending.mock.mockImplementationOnce(async () => 1);

      const application = await applicationService.apply(applicant, 'post-1', applyBody);

      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 1);
      const createArgs = mockApplicationRepo.create.mock.calls[0].arguments;
      assert.equal(createArgs[0].post_id, 'post-1');
      assert.equal(createArgs[0].provider_id, 'prov-1');
      assert.equal(createArgs[0].milestones.length, 2);
      assert.equal(createArgs[1], mockTx);
      assert.deepEqual(mockInvitationRepo.markAcceptedIfPending.mock.calls[0].arguments, ['post-1', 'prov-1', mockTx]);

      const notes = mockNotifications.notify.mock.calls.map((c) => c.arguments);
      assert.deepEqual(
        notes.map(([n]) => [n.recipientId, n.type]),
        [
          ['client-1', NotificationType.INVITATION_STATUS],
          ['client-1', NotificationType.NEW_APPLICATION],
        ]
      );
      assert.ok(notes.every(([, tx]) => tx === mockTx));
      assert.deepEqual(notes[0][0].attachTo, { model: 'jobInvitation', id: 'inv-1' });
      assert.deepEqual(notes[1][0].attachTo, { model: 'jobApplication', id: 'app-1' });
      assert.match(notes[1][0].message, /Mona Hassan applied/);

      assert.equal('noti_id' in application, false);
      assert.equal(application.permissions.canWithdraw, true);
    });

    it('sends only NEW_APPLICATION when there was no pending invitation', async () => {
      arrangeApply();
      mockApplicationRepo.create.mock.mockImplementationOnce(async () => makeApp());
      mockInvitationRepo.markAcceptedIfPending.mock.mockImplementationOnce(async () => 0);

      await applicationService.apply(applicant, 'post-1', applyBody);
      assert.equal(mockNotifications.notify.mock.callCount(), 1);
      assert.equal(mockNotifications.notify.mock.calls[0].arguments[0].type, NotificationType.NEW_APPLICATION);
    });
  });

  describe('changeStatus', () => {
    // findWithPost runs twice per change (load, then reload inside the tx): target the next two calls
    const arrangeChange = (app, count = 1) => {
      const next = mockApplicationRepo.findWithPost.mock.callCount();
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => app, next);
      mockApplicationRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => count);
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => app, next + 1);
    };

    it('accept creates a contract, moves an OPEN post to IN_PROGRESS and leaves other applications alone', async () => {
      arrangeChange(makeApp());
      await applicationService.changeStatus(owner, 'app-1', { status: ApplicationStatus.ACCEPTED });

      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 1);
      assert.deepEqual(mockApplicationRepo.updateStatusGuarded.mock.calls[0].arguments, [
        'app-1',
        ApplicationStatus.PENDING,
        ApplicationStatus.ACCEPTED,
        mockTx,
      ]);
      assert.deepEqual(mockContractRepo.create.mock.calls[0].arguments, [{ app_id: 'app-1' }, mockTx]);
      assert.deepEqual(mockPostRepo.updateStatusGuarded.mock.calls[0].arguments, [
        'post-1',
        JobPostStatus.OPEN,
        JobPostStatus.IN_PROGRESS,
        mockTx,
      ]);
      // only this application changed: no bulk rejection of the others
      assert.equal(mockApplicationRepo.updateStatusGuarded.mock.callCount(), 1);
      assert.equal(mockApplicationRepo.rejectPendingForPost.mock.callCount(), 0);

      const [note, tx] = mockNotifications.notify.mock.calls[0].arguments;
      assert.equal(tx, mockTx);
      assert.equal(note.recipientId, 'prov-1');
      assert.equal(note.type, NotificationType.APPLICATION_STATUS);
      assert.equal(note.link, '/contracts/contract-1');
    });

    it('accept on an IN_PROGRESS post (second hire) leaves the post status alone', async () => {
      arrangeChange(
        makeApp({ jobPost: { ...makeApp().jobPost, status: JobPostStatus.IN_PROGRESS } })
      );
      await applicationService.changeStatus(admin, 'app-1', { status: ApplicationStatus.ACCEPTED });

      assert.equal(mockContractRepo.create.mock.callCount(), 1);
      assert.equal(mockPostRepo.updateStatusGuarded.mock.callCount(), 0);
    });

    it('rejects decisions on closed posts with 409', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () =>
        makeApp({ jobPost: { ...makeApp().jobPost, status: JobPostStatus.CANCELLED } })
      );
      await assert.rejects(
        () => applicationService.changeStatus(owner, 'app-1', { status: ApplicationStatus.ACCEPTED }),
        (err) =>
          err.statusCode === 409 &&
          err.message === 'Applications can only be accepted or declined on open or in-progress posts'
      );
      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 0);
    });

    it('enforces actors: owner cannot withdraw (403), applicant cannot reject (403)', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      await assert.rejects(
        () => applicationService.changeStatus(owner, 'app-1', { status: ApplicationStatus.WITHDRAWN }),
        (err) => err.statusCode === 403
      );

      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      await assert.rejects(
        () => applicationService.changeStatus(applicant, 'app-1', { status: ApplicationStatus.REJECTED }),
        (err) => err.statusCode === 403
      );
    });

    it('hides the application from unrelated providers (404)', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      await assert.rejects(
        () => applicationService.changeStatus(otherProvider, 'app-1', { status: ApplicationStatus.WITHDRAWN }),
        (err) => err.statusCode === 404 && err.message === 'Application not found'
      );
    });

    it('returns 409 when the guarded update changes nothing, without side effects', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      mockApplicationRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => 0);

      await assert.rejects(
        () => applicationService.changeStatus(owner, 'app-1', { status: ApplicationStatus.ACCEPTED }),
        (err) =>
          err.statusCode === 409 &&
          err.message === 'Application status was changed by someone else, reload and try again'
      );
      assert.equal(mockContractRepo.create.mock.callCount(), 0);
      assert.equal(mockNotifications.notify.mock.callCount(), 0);
    });

    it('reject notifies the provider with the reason; withdraw notifies the post owner', async () => {
      arrangeChange(makeApp());
      await applicationService.changeStatus(owner, 'app-1', {
        status: ApplicationStatus.REJECTED,
        reason: 'Budget too high',
      });
      const rejectNote = mockNotifications.notify.mock.calls[0].arguments[0];
      assert.equal(rejectNote.recipientId, 'prov-1');
      assert.match(rejectNote.message, /declined: Budget too high/);
      assert.equal(mockContractRepo.create.mock.callCount(), 0);

      arrangeChange(makeApp());
      await applicationService.changeStatus(applicant, 'app-1', { status: ApplicationStatus.WITHDRAWN });
      const withdrawNote = mockNotifications.notify.mock.calls[1].arguments[0];
      assert.equal(withdrawNote.recipientId, 'client-1');
      assert.equal(withdrawNote.type, NotificationType.APPLICATION_STATUS);
    });
  });

  describe('updateApplication', () => {
    it('hides other applications (404) and blocks non-PENDING edits (409)', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      await assert.rejects(
        () => applicationService.updateApplication(otherProvider, 'app-1', { message: 'x' }),
        (err) => err.statusCode === 404
      );

      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () =>
        makeApp({ status: ApplicationStatus.ACCEPTED })
      );
      await assert.rejects(
        () => applicationService.updateApplication(applicant, 'app-1', { message: 'x' }),
        (err) => err.statusCode === 409 && err.message === 'Only pending applications can be edited'
      );
    });

    it('re-checks a bid-only edit against the stored milestones (400)', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      await assert.rejects(
        () => applicationService.updateApplication(applicant, 'app-1', { bid: 2000 }),
        (err) => err.statusCode === 400 && err.message === 'Milestone amounts must add up to the bid'
      );
      assert.equal(mockApplicationRepo.updateWithMilestones.mock.callCount(), 0);
    });

    it('re-checks a milestones-only edit against the stored bid and start date (400)', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      await assert.rejects(
        () =>
          applicationService.updateApplication(applicant, 'app-1', {
            milestones: [{ title: 'All', amount: 1200, due_date: new Date('2027-01-20') }],
          }),
        (err) => err.statusCode === 400 && /add up to the bid/.test(err.message)
      );

      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      await assert.rejects(
        () =>
          applicationService.updateApplication(applicant, 'app-1', {
            milestones: [{ title: 'All', amount: 1500, due_date: new Date('2027-01-05') }],
          }),
        (err) => err.statusCode === 400 && /on or after the start date/.test(err.message)
      );
    });

    it('re-checks a start-date-only edit against the stored due dates (400)', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      await assert.rejects(
        () => applicationService.updateApplication(applicant, 'app-1', { start_date: new Date('2027-01-20') }),
        (err) => err.statusCode === 400 && /on or after the start date/.test(err.message)
      );
    });

    it('splits milestones from the scalar fields on a valid edit', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      mockApplicationRepo.updateWithMilestones.mock.mockImplementationOnce(async () => makeApp({ bid: '1500' }));

      const milestones = [{ title: 'All', amount: 1500, due_date: new Date('2027-01-20') }];
      await applicationService.updateApplication(applicant, 'app-1', { message: 'New', milestones });

      assert.deepEqual(mockApplicationRepo.updateWithMilestones.mock.calls[0].arguments, [
        'app-1',
        { data: { message: 'New' }, milestones },
      ]);
    });
  });

  describe('queries', () => {
    it('lets the provider scope win and attaches per-item permissions', async () => {
      mockApplicationRepo.list.mock.mockImplementationOnce(async () => ({ items: [makeApp()], total: 1 }));

      const res = await applicationService.listApplications(applicant, {
        page: 1,
        limit: 20,
        providerId: 'prov-9',
      });

      assert.equal(mockApplicationRepo.list.mock.calls[0].arguments[0].providerId, 'prov-1');
      assert.equal(res.items[0].permissions.canEdit, true);
      assert.equal(res.items[0].provider.provider_type, 'worker');
      assert.deepEqual(res.meta, { page: 1, limit: 20, total: 1, pages: 1 });
    });

    it('getApplication returns { application, permissions } and 404s when hidden', async () => {
      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => makeApp());
      const res = await applicationService.getApplication(owner, 'app-1');
      assert.equal(res.application.app_id, 'app-1');
      assert.equal(res.permissions.canAccept, true);

      mockApplicationRepo.findWithPost.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () => applicationService.getApplication(owner, 'app-x'),
        (err) => err.statusCode === 404
      );
    });
  });
});
