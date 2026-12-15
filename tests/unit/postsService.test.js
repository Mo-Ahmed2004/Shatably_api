import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApplicationStatus,
  InvitationStatus,
  JobPostStatus,
  NotificationType,
  trade_types,
} from '@prisma/client';
import { ROLES, STORAGE, UPLOADS } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockTx = { __tx: true };

const mockPostRepo = {
  findById: mock.fn(),
  list: mock.fn(),
  listOpenByTrades: mock.fn(),
  countPhotos: mock.fn(),
  findPhoto: mock.fn(),
  create: mock.fn(),
  update: mock.fn(),
  updateStatusGuarded: mock.fn(),
  addPhotos: mock.fn(),
  deletePhoto: mock.fn(),
};

const mockApplicationRepo = {
  findByPostAndProvider: mock.fn(),
  listForPost: mock.fn(async () => []),
  listPostIdsForProvider: mock.fn(),
  countAcceptedForPost: mock.fn(),
  listPendingForPost: mock.fn(),
  rejectPendingForPost: mock.fn(),
};

const mockInvitationRepo = {
  findByPostAndProvider: mock.fn(),
  listForPost: mock.fn(async () => []),
  listPendingForPost: mock.fn(),
  deletePendingForPost: mock.fn(),
};

const mockProviderRepo = {
  findProfileById: mock.fn(),
  isVerified: mock.fn(),
};

const mockStorage = {
  saveFile: mock.fn(),
  deleteFile: mock.fn(),
  deleteFiles: mock.fn(async () => []),
  publicUrl: mock.fn((key) => `https://storage.test/shatably-public/${key}`),
  signedReadUrl: mock.fn(),
};

const mockNotifications = {
  notify: mock.fn(async () => ({})),
  notifyMany: mock.fn(async () => []),
};

const mockTransaction = {
  runInTransaction: mock.fn(async (work) => work(mockTx)),
};

let postService;

before(async () => {
  mock.module('../../src/repositories/posts.js', { exports: mockPostRepo });
  mock.module('../../src/repositories/applications.js', { exports: mockApplicationRepo });
  mock.module('../../src/repositories/invitations.js', { exports: mockInvitationRepo });
  mock.module('../../src/repositories/providers.js', { exports: mockProviderRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });
  mock.module('../../src/utils/storage.js', { exports: mockStorage });

  postService = await import('../../src/services/posts.js');
});

const owner = { u_id: 'client-1', role: ROLES.CLIENT };
const otherClient = { u_id: 'client-2', role: ROLES.CLIENT };
const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const admin = { u_id: 'admin-1', role: ROLES.ADMIN };

const makePost = (overrides = {}) => ({
  post_id: 'post-1',
  posted_by: 'client-1',
  title: 'Fix kitchen',
  description: null,
  property_type: 'Apartment',
  property_space: null,
  location: 'Cairo',
  budget: '1000',
  status: JobPostStatus.OPEN,
  created_at: new Date('2026-12-10T10:00:00Z'),
  trades: [{ type: trade_types.PLUMBING, count: 1 }],
  photos: [{ id: 'photo-1', photo_url: 'post-photos/a.png' }],
  client: { user: { u_id: 'client-1', fname: 'Ahmed', lname: 'Ali', city: 'Cairo' } },
  ...overrides,
});

const makeFiles = (n) =>
  Array.from({ length: n }, (_, i) => ({
    buffer: Buffer.from(`img-${i}`),
    originalname: `photo-${i}.png`,
    mimetype: 'image/png',
  }));

const allMocks = [
  mockPostRepo,
  mockApplicationRepo,
  mockInvitationRepo,
  mockProviderRepo,
  mockStorage,
  mockNotifications,
  mockTransaction,
];

describe('postsService', () => {
  beforeEach(() => {
    allMocks.forEach((group) => Object.values(group).forEach((fn) => fn.mock.resetCalls()));
  });

  describe('listPosts', () => {
    it('lets the client scope win over a postedBy query param and drops status for non-admins', async () => {
      mockPostRepo.list.mock.mockImplementationOnce(async () => ({ items: [makePost()], total: 1 }));

      const res = await postService.listPosts(owner, {
        page: 1,
        limit: 20,
        postedBy: 'client-2',
        status: JobPostStatus.BANNED,
      });

      const filters = mockPostRepo.list.mock.calls[0].arguments[0];
      assert.equal(filters.postedBy, 'client-1');
      assert.equal('status' in filters, false);
      assert.equal(filters.statuses, undefined);
      assert.deepEqual(res.meta, { page: 1, limit: 20, total: 1, pages: 1 });
      assert.deepEqual(res.items[0].photos, [
        { id: 'photo-1', url: 'https://storage.test/shatably-public/post-photos/a.png' },
      ]);
      assert.deepEqual(res.items[0].client, { u_id: 'client-1', fname: 'Ahmed', lname: 'Ali', city: 'Cairo' });
    });

    it('forces OPEN for providers and honours status for admins', async () => {
      mockPostRepo.list.mock.mockImplementation(async () => ({ items: [], total: 0 }));

      await postService.listPosts(provider, { page: 1, limit: 20, status: JobPostStatus.BANNED });
      assert.deepEqual(mockPostRepo.list.mock.calls[0].arguments[0].statuses, [JobPostStatus.OPEN]);

      await postService.listPosts(admin, { page: 1, limit: 20, status: JobPostStatus.BANNED });
      assert.deepEqual(mockPostRepo.list.mock.calls[1].arguments[0].statuses, [JobPostStatus.BANNED]);

      mockPostRepo.list.mock.restore();
    });
  });

  describe('listRecommended', () => {
    it('returns no items when the provider has no trades', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () => ({
        trades: [],
        user: { city: 'Cairo' },
      }));

      assert.deepEqual(await postService.listRecommended(provider), { items: [] });
      assert.equal(mockPostRepo.listOpenByTrades.mock.callCount(), 0);
    });

    it('excludes already-applied posts and ranks the city match first', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () => ({
        trades: [{ trade: trade_types.PLUMBING }],
        user: { city: 'Giza' },
      }));
      mockApplicationRepo.listPostIdsForProvider.mock.mockImplementationOnce(async () => [
        { post_id: 'applied-1' },
      ]);
      mockPostRepo.listOpenByTrades.mock.mockImplementationOnce(async () => [
        makePost({ post_id: 'cairo', location: 'Cairo', created_at: new Date('2026-12-11') }),
        makePost({ post_id: 'giza', location: 'Dokki, Giza', created_at: new Date('2026-12-01') }),
      ]);

      const res = await postService.listRecommended(provider);

      assert.deepEqual(mockPostRepo.listOpenByTrades.mock.calls[0].arguments[0], {
        trades: [trade_types.PLUMBING],
        excludePostIds: ['applied-1'],
      });
      assert.deepEqual(
        res.items.map((p) => p.post_id),
        ['giza', 'cairo']
      );
    });
  });

  describe('getPost', () => {
    it('returns 404 for another client and for a provider on a CANCELLED post without application', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      await assert.rejects(
        () => postService.getPost(otherClient, 'post-1'),
        (err) => err.statusCode === 404 && err.message === 'Post not found'
      );

      mockPostRepo.findById.mock.mockImplementationOnce(async () =>
        makePost({ status: JobPostStatus.CANCELLED })
      );
      mockApplicationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => null);
      mockInvitationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => null);
      mockProviderRepo.isVerified.mock.mockImplementationOnce(async () => true);
      await assert.rejects(
        () => postService.getPost(provider, 'post-1'),
        (err) => err.statusCode === 404
      );
    });

    it('computes canApply from provider verification', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockApplicationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => null);
      mockInvitationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => null);
      mockProviderRepo.isVerified.mock.mockImplementationOnce(async () => false);

      const res = await postService.getPost(provider, 'post-1');
      assert.equal(res.permissions.canApply, false);
      assert.equal(res.post.photos[0].url, 'https://storage.test/shatably-public/post-photos/a.png');
      assert.equal('photo_url' in res.post.photos[0], false);
    });

    it('owner payload: applications with per-item permissions + invitations; canEdit off once one is accepted', async () => {
      const providerSummary = {
        u_id: 'prov-1',
        avg_rating: null,
        user: { fname: 'Mona', lname: 'Hassan', city: 'Giza' },
        worker: { provider_id: 'prov-1' },
        contractingCompany: null,
      };
      const jobPost = { post_id: 'post-1', title: 'Fix kitchen', status: JobPostStatus.OPEN, posted_by: 'client-1' };
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockApplicationRepo.listForPost.mock.mockImplementationOnce(async () => [
        { app_id: 'a1', provider_id: 'prov-1', noti_id: 'n1', status: ApplicationStatus.ACCEPTED, jobPost, provider: providerSummary, milestones: [] },
        { app_id: 'a2', provider_id: 'prov-2', noti_id: null, status: ApplicationStatus.PENDING, jobPost, provider: providerSummary, milestones: [] },
      ]);
      mockInvitationRepo.listForPost.mock.mockImplementationOnce(async () => [
        { inv_id: 'i1', provider_id: 'prov-3', status: InvitationStatus.PENDING, jobPost: { ...jobPost, client: null }, provider: providerSummary },
      ]);

      const res = await postService.getPost(owner, 'post-1');

      assert.equal(res.permissions.canEdit, false);
      assert.equal(res.permissions.canInvite, true);
      assert.equal(mockApplicationRepo.countAcceptedForPost.mock.callCount(), 0);

      assert.equal(res.applications.length, 2);
      assert.deepEqual(res.applications[0].permissions, {
        canAccept: false,
        canDecline: false,
        canWithdraw: false,
        canEdit: false,
      });
      assert.deepEqual(res.applications[1].permissions, {
        canAccept: true,
        canDecline: true,
        canWithdraw: false,
        canEdit: false,
      });
      assert.equal('noti_id' in res.applications[0], false);
      assert.equal(res.applications[0].provider.provider_type, 'worker');
      assert.equal(res.applications[0].provider.fname, 'Mona');

      assert.equal(res.invitations.length, 1);
      assert.equal(res.invitations[0].permissions.canCancel, true);
      assert.equal('myApplication' in res, false);
    });

    it('provider payload: myApplication / myInvitation, never the hiring lists', async () => {
      const jobPost = { post_id: 'post-1', title: 'Fix kitchen', status: JobPostStatus.OPEN, posted_by: 'client-1' };
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockApplicationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => ({
        app_id: 'a1',
        provider_id: 'prov-1',
        status: ApplicationStatus.PENDING,
        jobPost,
        milestones: [],
      }));
      mockInvitationRepo.findByPostAndProvider.mock.mockImplementationOnce(async () => null);
      mockProviderRepo.isVerified.mock.mockImplementationOnce(async () => true);

      const res = await postService.getPost(provider, 'post-1');

      assert.equal(res.myApplication.app_id, 'a1');
      assert.equal(res.myApplication.permissions.canWithdraw, true);
      assert.equal(res.myInvitation, null);
      assert.equal(res.permissions.canApply, false); // already applied
      assert.equal(res.permissions.canWithdraw, true);
      assert.equal('applications' in res, false);
      assert.equal(mockApplicationRepo.listForPost.mock.callCount(), 0);
    });
  });

  describe('createPost', () => {
    const body = {
      title: 'Fix kitchen',
      property_type: 'Apartment',
      location: 'Cairo',
      trades: [{ type: trade_types.PLUMBING, count: 1 }],
    };

    it('stores photos in the public bucket and passes the keys to create', async () => {
      mockStorage.saveFile.mock.mockImplementationOnce(async () => ({ key: 'post-photos/1.png' }), 0);
      mockStorage.saveFile.mock.mockImplementationOnce(async () => ({ key: 'post-photos/2.png' }), 1);
      mockPostRepo.create.mock.mockImplementationOnce(async () =>
        makePost({ photos: [{ id: 'p1', photo_url: 'post-photos/1.png' }] })
      );

      const post = await postService.createPost(owner, body, makeFiles(2));

      assert.equal(mockStorage.saveFile.mock.calls[0].arguments[1].folder, STORAGE.FOLDERS.POST_PHOTOS);
      assert.equal(mockStorage.saveFile.mock.calls[0].arguments[1].visibility, STORAGE.VISIBILITY.PUBLIC);
      const createArgs = mockPostRepo.create.mock.calls[0].arguments[0];
      assert.equal(createArgs.posted_by, 'client-1');
      assert.deepEqual(createArgs.photoUrls, ['post-photos/1.png', 'post-photos/2.png']);
      assert.deepEqual(createArgs.trades, body.trades);
      assert.equal('trades' in createArgs.data, false);
      assert.equal(post.photos[0].url, 'https://storage.test/shatably-public/post-photos/1.png');
    });

    it('deletes uploaded objects when create throws', async () => {
      mockStorage.saveFile.mock.mockImplementationOnce(async () => ({ key: 'post-photos/x.png' }));
      mockPostRepo.create.mock.mockImplementationOnce(async () => {
        throw new Error('DB connection lost');
      });

      await assert.rejects(() => postService.createPost(owner, body, makeFiles(1)), /DB connection lost/);
      assert.equal(mockStorage.deleteFiles.mock.callCount(), 1);
      assert.deepEqual(mockStorage.deleteFiles.mock.calls[0].arguments, [
        ['post-photos/x.png'],
        STORAGE.VISIBILITY.PUBLIC,
      ]);
    });

    it('rejects more than 10 photos with 400 before touching storage', async () => {
      await assert.rejects(
        () => postService.createPost(owner, body, makeFiles(UPLOADS.MAX_POST_PHOTOS + 1)),
        (err) => err.statusCode === 400 && err.message === 'A post can have at most 10 photos'
      );
      assert.equal(mockStorage.saveFile.mock.callCount(), 0);
    });
  });

  describe('updatePost', () => {
    it('hides posts from non-owners with 404', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      await assert.rejects(
        () => postService.updatePost(otherClient, 'post-1', { title: 'x' }),
        (err) => err.statusCode === 404
      );
    });

    it('blocks edits when the post is not OPEN (409)', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () =>
        makePost({ status: JobPostStatus.IN_PROGRESS })
      );
      await assert.rejects(
        () => postService.updatePost(owner, 'post-1', { title: 'x' }),
        (err) => err.statusCode === 409 && err.message === 'Only open posts can be edited'
      );
      assert.equal(mockPostRepo.update.mock.callCount(), 0);
    });

    it('blocks edits when an application was accepted (409)', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockApplicationRepo.countAcceptedForPost.mock.mockImplementationOnce(async () => 1);
      await assert.rejects(
        () => postService.updatePost(owner, 'post-1', { title: 'x' }),
        (err) =>
          err.statusCode === 409 &&
          err.message === 'Posts with an accepted application cannot be edited'
      );
      assert.equal(mockPostRepo.update.mock.callCount(), 0);
    });

    it('splits trades from the scalar fields', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockApplicationRepo.countAcceptedForPost.mock.mockImplementationOnce(async () => 0);
      mockPostRepo.update.mock.mockImplementationOnce(async () => makePost({ title: 'New' }));

      const trades = [{ type: trade_types.PAINTING, count: 2 }];
      const post = await postService.updatePost(owner, 'post-1', { title: 'New', trades });

      assert.deepEqual(mockPostRepo.update.mock.calls[0].arguments, [
        'post-1',
        { data: { title: 'New' }, trades },
      ]);
      assert.equal(post.title, 'New');
    });
  });

  describe('changeStatus', () => {
    it('cancel rejects pending applications, deletes invitations and notifies all in one transaction', async () => {
      mockPostRepo.findById.mock.mockImplementation(async () => makePost());
      mockPostRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockApplicationRepo.listPendingForPost.mock.mockImplementationOnce(async () => [
        { app_id: 'a1', provider_id: 'prov-1' },
        { app_id: 'a2', provider_id: 'prov-2' },
      ]);
      mockApplicationRepo.rejectPendingForPost.mock.mockImplementationOnce(async () => ({ count: 2 }));
      mockInvitationRepo.listPendingForPost.mock.mockImplementationOnce(async () => [
        { inv_id: 'i1', provider_id: 'prov-3' },
      ]);
      mockInvitationRepo.deletePendingForPost.mock.mockImplementationOnce(async () => ({ count: 1 }));

      await postService.changeStatus(owner, 'post-1', { status: JobPostStatus.CANCELLED });
      mockPostRepo.findById.mock.restore();

      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 1);
      assert.deepEqual(mockPostRepo.updateStatusGuarded.mock.calls[0].arguments, [
        'post-1',
        JobPostStatus.OPEN,
        JobPostStatus.CANCELLED,
        mockTx,
      ]);
      assert.equal(mockApplicationRepo.rejectPendingForPost.mock.calls[0].arguments[1], mockTx);
      assert.equal(mockInvitationRepo.deletePendingForPost.mock.calls[0].arguments[1], mockTx);

      const [appNotes, appTx] = mockNotifications.notifyMany.mock.calls[0].arguments;
      assert.equal(appTx, mockTx);
      assert.deepEqual(
        appNotes.map((n) => [n.recipientId, n.type]),
        [
          ['prov-1', NotificationType.APPLICATION_STATUS],
          ['prov-2', NotificationType.APPLICATION_STATUS],
        ]
      );
      assert.equal(appNotes[0].message, "The post 'Fix kitchen' was cancelled");

      const [invNotes] = mockNotifications.notifyMany.mock.calls[1].arguments;
      assert.deepEqual(
        invNotes.map((n) => [n.recipientId, n.type]),
        [['prov-3', NotificationType.INVITATION_STATUS]]
      );
      assert.equal(mockNotifications.notify.mock.callCount(), 0); // owner is not notified of their own cancel
    });

    it('admin BANNED closes pending hiring and notifies the owner with the reason', async () => {
      mockPostRepo.findById.mock.mockImplementation(async () => makePost());
      mockPostRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));
      mockApplicationRepo.listPendingForPost.mock.mockImplementationOnce(async () => []);
      mockApplicationRepo.rejectPendingForPost.mock.mockImplementationOnce(async () => ({ count: 0 }));
      mockInvitationRepo.listPendingForPost.mock.mockImplementationOnce(async () => []);
      mockInvitationRepo.deletePendingForPost.mock.mockImplementationOnce(async () => ({ count: 0 }));

      await postService.changeStatus(admin, 'post-1', {
        status: JobPostStatus.BANNED,
        reason: 'Spam listing',
      });
      mockPostRepo.findById.mock.restore();

      assert.equal(mockApplicationRepo.rejectPendingForPost.mock.callCount(), 1);
      assert.equal(mockInvitationRepo.deletePendingForPost.mock.callCount(), 1);
      const [note, tx] = mockNotifications.notify.mock.calls[0].arguments;
      assert.equal(tx, mockTx);
      assert.equal(note.recipientId, 'client-1');
      assert.equal(note.type, NotificationType.POST_STATUS);
      assert.match(note.message, /Spam listing/);
    });

    it('admin re-opening a BANNED post notifies the owner', async () => {
      mockPostRepo.findById.mock.mockImplementation(async () =>
        makePost({ status: JobPostStatus.BANNED })
      );
      mockPostRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 1 }));

      await postService.changeStatus(admin, 'post-1', { status: JobPostStatus.OPEN });
      mockPostRepo.findById.mock.restore();

      assert.equal(mockNotifications.notify.mock.calls[0].arguments[0].type, NotificationType.POST_STATUS);
      assert.equal(mockApplicationRepo.rejectPendingForPost.mock.callCount(), 0);
    });

    it('returns 409 when the guarded update matches nothing, with no side effects', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockPostRepo.updateStatusGuarded.mock.mockImplementationOnce(async () => ({ count: 0 }));

      await assert.rejects(
        () => postService.changeStatus(owner, 'post-1', { status: JobPostStatus.CANCELLED }),
        (err) =>
          err.statusCode === 409 &&
          err.message === 'Post status was changed by someone else, reload and try again'
      );
      assert.equal(mockApplicationRepo.rejectPendingForPost.mock.callCount(), 0);
      assert.equal(mockNotifications.notifyMany.mock.callCount(), 0);
    });

    it('enforces the transitions table (owner cannot ban: 403; another client: 404)', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      await assert.rejects(
        () => postService.changeStatus(owner, 'post-1', { status: JobPostStatus.BANNED }),
        (err) => err.statusCode === 403
      );

      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      await assert.rejects(
        () => postService.changeStatus(otherClient, 'post-1', { status: JobPostStatus.CANCELLED }),
        (err) => err.statusCode === 404
      );
      assert.equal(mockTransaction.runInTransaction.mock.callCount(), 0);
    });
  });

  describe('photos', () => {
    it('rejects adding photos past the 10-photo limit across existing + new (409)', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockPostRepo.countPhotos.mock.mockImplementationOnce(async () => 8);

      await assert.rejects(
        () => postService.addPhotos(owner, 'post-1', makeFiles(3)),
        (err) => err.statusCode === 409 && err.message === 'A post can have at most 10 photos'
      );
      assert.equal(mockStorage.saveFile.mock.callCount(), 0);
    });

    it('adds photos up to exactly 10', async () => {
      mockPostRepo.findById.mock.mockImplementation(async () => makePost());
      mockPostRepo.countPhotos.mock.mockImplementationOnce(async () => 8);
      mockStorage.saveFile.mock.mockImplementation(async () => ({ key: 'post-photos/n.png' }));
      mockPostRepo.addPhotos.mock.mockImplementationOnce(async () => ({ count: 2 }));

      await postService.addPhotos(owner, 'post-1', makeFiles(2));
      mockPostRepo.findById.mock.restore();
      mockStorage.saveFile.mock.restore();

      assert.deepEqual(mockPostRepo.addPhotos.mock.calls[0].arguments, [
        'post-1',
        ['post-photos/n.png', 'post-photos/n.png'],
      ]);
    });

    it('blocks photo changes on non-OPEN posts (409)', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () =>
        makePost({ status: JobPostStatus.CANCELLED })
      );
      await assert.rejects(
        () => postService.addPhotos(owner, 'post-1', makeFiles(1)),
        (err) => err.statusCode === 409
      );
    });

    it('deletes a photo row then its public object; 404 for a photo of another post', async () => {
      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockPostRepo.findPhoto.mock.mockImplementationOnce(async () => ({
        id: 'photo-9',
        post_id: 'post-other',
        photo_url: 'post-photos/z.png',
      }));
      await assert.rejects(
        () => postService.deletePhoto(owner, 'post-1', 'photo-9'),
        (err) => err.statusCode === 404 && err.message === 'Photo not found'
      );

      mockPostRepo.findById.mock.mockImplementationOnce(async () => makePost());
      mockPostRepo.findPhoto.mock.mockImplementationOnce(async () => ({
        id: 'photo-1',
        post_id: 'post-1',
        photo_url: 'post-photos/a.png',
      }));
      await postService.deletePhoto(owner, 'post-1', 'photo-1');
      assert.deepEqual(mockPostRepo.deletePhoto.mock.calls[0].arguments, ['photo-1']);
      assert.deepEqual(mockStorage.deleteFile.mock.calls[0].arguments, [
        'post-photos/a.png',
        STORAGE.VISIBILITY.PUBLIC,
      ]);
    });
  });
});
