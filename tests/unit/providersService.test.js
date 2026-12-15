import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  JobPostStatus,
  NotificationType,
  ProviderDocStatus,
  UserStatus,
  trade_types,
} from '@prisma/client';
import { ROLES, STORAGE } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockTx = { __tx: true };

const mockProviderRepo = {
  providerSummarySelect: {},
  search: mock.fn(),
  findProfileById: mock.fn(),
  isVerified: mock.fn(),
  updateProfile: mock.fn(),
  listDocs: mock.fn(),
  findDoc: mock.fn(),
  createDocs: mock.fn(),
  deleteDoc: mock.fn(),
  updateDocStatus: mock.fn(),
};

const mockPostRepo = {
  findById: mock.fn(),
};

const mockApplicationRepo = {
  listProviderIdsForPost: mock.fn(),
};

const mockInvitationRepo = {
  listProviderIdsForPost: mock.fn(),
};

const mockContractRepo = {
  existsBetween: mock.fn(),
};

const mockPortfolioRepo = {
  listForProvider: mock.fn(async () => []),
};

const mockStorage = {
  saveFile: mock.fn(),
  saveFiles: mock.fn(),
  deleteFile: mock.fn(),
  deleteFiles: mock.fn(),
  publicUrl: mock.fn((key) => `https://storage.test/shatably-public/${key}`),
  signedReadUrl: mock.fn(),
};

const mockNotifications = {
  notify: mock.fn(),
};

const mockTransaction = {
  runInTransaction: mock.fn(async (work) => work(mockTx)),
};

let providerService;

before(async () => {
  mock.module('../../src/repositories/providers.js', { exports: mockProviderRepo });
  mock.module('../../src/repositories/posts.js', { exports: mockPostRepo });
  mock.module('../../src/repositories/applications.js', { exports: mockApplicationRepo });
  mock.module('../../src/repositories/invitations.js', { exports: mockInvitationRepo });
  mock.module('../../src/repositories/contracts.js', { exports: mockContractRepo });
  mock.module('../../src/repositories/portfolio.js', { exports: mockPortfolioRepo });
  mock.module('../../src/repositories/transaction.js', { exports: mockTransaction });
  mock.module('../../src/services/notifications.js', { exports: mockNotifications });
  mock.module('../../src/utils/storage.js', { exports: mockStorage });

  providerService = await import('../../src/services/providers.js');
});

const makeProviderRecord = (overrides = {}) => ({
  u_id: 'prov-1',
  description: 'Experienced pro',
  doc_status: ProviderDocStatus.APPROVED,
  avg_rating: '4.80',
  verified_by_admin_id: 'admin-1',
  verified_at: new Date('2026-12-01T10:00:00Z'),
  user: {
    u_id: 'prov-1',
    fname: 'Mona',
    lname: 'Hassan',
    email: 'mona@example.com',
    phone_num: '01198765432',
    city: 'Giza',
    area: null,
    street: null,
    status: UserStatus.ACTIVE,
    preferred_lang: 'en',
    created_at: new Date('2026-12-01T09:00:00Z'),
  },
  trades: [{ trade: trade_types.ELECTRICAL }],
  worker: { hourly_rate: '150', availability: 'Weekdays', experience: '10y' },
  contractingCompany: null,
  ...overrides,
});

describe('providersService', () => {
  const clientViewer = { u_id: 'client-1', role: ROLES.CLIENT };
  const providerViewer = { u_id: 'prov-1', role: ROLES.PROVIDER };
  const adminViewer = { u_id: 'admin-1', role: ROLES.ADMIN };

  beforeEach(() => {
    Object.values(mockProviderRepo).forEach((fn) => fn.mock?.resetCalls());
    [
      mockPostRepo,
      mockApplicationRepo,
      mockInvitationRepo,
      mockContractRepo,
      mockPortfolioRepo,
    ].forEach((group) => Object.values(group).forEach((fn) => fn.mock.resetCalls()));
    Object.values(mockStorage).forEach((fn) => fn.mock.resetCalls());
    mockNotifications.notify.mock.resetCalls();
    mockTransaction.runInTransaction.mock.resetCalls();
  });

  describe('searchProviders & getProvider', () => {
    it('enforces visibility scope and strips contact fields in search results', async () => {
      mockProviderRepo.search.mock.mockImplementationOnce(async () => ({
        items: [makeProviderRecord()],
        total: 1,
      }));

      const res = await providerService.searchProviders(clientViewer, {
        page: 1,
        limit: 20,
        doc_status: ProviderDocStatus.PENDING,
      });

      assert.equal(mockProviderRepo.search.mock.calls[0].arguments[0].onlyVisible, true);
      assert.equal('email' in res.items[0], false);
      assert.equal('phone_num' in res.items[0], false);
      assert.deepEqual(res.items[0].trades, [trade_types.ELECTRICAL]);
    });

    it('hides unverified provider from client (404) and strips contact for client on approved provider', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () =>
        makeProviderRecord({ doc_status: ProviderDocStatus.PENDING })
      );
      await assert.rejects(
        () => providerService.getProvider(clientViewer, 'prov-1'),
        (err) => err.statusCode === 404
      );

      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () => makeProviderRecord());
      mockContractRepo.existsBetween.mock.mockImplementationOnce(async () => false);
      const view = await providerService.getProvider(clientViewer, 'prov-1');
      assert.equal('email' in view.provider, false);
      assert.equal('phone_num' in view.provider, false);
      assert.deepEqual(mockContractRepo.existsBetween.mock.calls[0].arguments, ['client-1', 'prov-1']);
      assert.deepEqual(view.permissions, {
        canEdit: false,
        canVerify: false,
        canViewDocs: false,
        canInvite: false,
        canChat: true,
      });
    });

    it('shows contact info to a client who shares a contract with the provider', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () => makeProviderRecord());
      mockContractRepo.existsBetween.mock.mockImplementationOnce(async () => true);

      const view = await providerService.getProvider(clientViewer, 'prov-1');
      assert.equal(view.provider.email, 'mona@example.com');
      assert.equal(view.provider.phone_num, '01198765432');
      assert.deepEqual(mockContractRepo.existsBetween.mock.calls[0].arguments, ['client-1', 'prov-1']);
    });

    it('skips contract lookup when admin or self views the provider profile', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () => makeProviderRecord());
      const adminView = await providerService.getProvider(adminViewer, 'prov-1');
      assert.equal(adminView.provider.email, 'mona@example.com');
      assert.equal(mockContractRepo.existsBetween.mock.callCount(), 0);

      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () => makeProviderRecord());
      const selfView = await providerService.getProvider(providerViewer, 'prov-1');
      assert.equal(selfView.provider.phone_num, '01198765432');
      assert.equal(mockContractRepo.existsBetween.mock.callCount(), 0);
    });

    it('embeds the first 3 portfolio items and the total count in the profile', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () => makeProviderRecord());
      mockPortfolioRepo.listForProvider.mock.mockImplementationOnce(async () =>
        ['1', '2', '3', '4'].map((n) => ({
          pid: `item-${n}`,
          title: `Job ${n}`,
          description: null,
          images: [{ id: `img-${n}`, image_url: `portfolio/${n}.png` }],
          contractPortfolio: { contract_id: `contract-${n}` },
        }))
      );

      const view = await providerService.getProvider(adminViewer, 'prov-1');

      assert.equal(mockPortfolioRepo.listForProvider.mock.calls[0].arguments[0], 'prov-1');
      assert.equal(view.portfolioCount, 4);
      assert.deepEqual(view.portfolio.map((item) => item.pid), ['item-1', 'item-2', 'item-3']);
      assert.equal(
        view.portfolio[0].images[0].url,
        'https://storage.test/shatably-public/portfolio/1.png'
      );
    });
  });

  describe('searchProviders with forPost (invite screen)', () => {
    const postId = 'post-1';
    const makeOtherProvider = (u_id) =>
      makeProviderRecord({ u_id, user: { ...makeProviderRecord().user, u_id } });

    it('adds alreadyInvited / alreadyApplied / canInvite for the owning client', async () => {
      mockProviderRepo.search.mock.mockImplementationOnce(async () => ({
        items: [makeProviderRecord(), makeOtherProvider('prov-2'), makeOtherProvider('prov-3')],
        total: 3,
      }));
      mockPostRepo.findById.mock.mockImplementationOnce(async () => ({
        post_id: postId,
        posted_by: 'client-1',
        status: JobPostStatus.OPEN,
      }));
      mockInvitationRepo.listProviderIdsForPost.mock.mockImplementationOnce(async () => [
        { provider_id: 'prov-1' },
      ]);
      mockApplicationRepo.listProviderIdsForPost.mock.mockImplementationOnce(async () => [
        { provider_id: 'prov-2' },
      ]);

      const res = await providerService.searchProviders(clientViewer, {
        page: 1,
        limit: 20,
        forPost: postId,
      });

      assert.equal('forPost' in mockProviderRepo.search.mock.calls[0].arguments[0], false);
      const [invited, applied, fresh] = res.items;
      assert.deepEqual(
        [invited.alreadyInvited, invited.alreadyApplied, invited.permissions.canInvite],
        [true, false, false]
      );
      assert.deepEqual(
        [applied.alreadyInvited, applied.alreadyApplied, applied.permissions.canInvite],
        [false, true, false]
      );
      assert.deepEqual(
        [fresh.alreadyInvited, fresh.alreadyApplied, fresh.permissions.canInvite],
        [false, false, true]
      );
    });

    it('turns canInvite off when the post is no longer OPEN', async () => {
      mockProviderRepo.search.mock.mockImplementationOnce(async () => ({
        items: [makeProviderRecord()],
        total: 1,
      }));
      mockPostRepo.findById.mock.mockImplementationOnce(async () => ({
        post_id: postId,
        posted_by: 'client-1',
        status: JobPostStatus.IN_PROGRESS,
      }));
      mockInvitationRepo.listProviderIdsForPost.mock.mockImplementationOnce(async () => []);
      mockApplicationRepo.listProviderIdsForPost.mock.mockImplementationOnce(async () => []);

      const res = await providerService.searchProviders(clientViewer, { page: 1, limit: 20, forPost: postId });
      assert.equal(res.items[0].permissions.canInvite, false);
    });

    it('ignores forPost for anyone but the owning client (no flags, no error)', async () => {
      const viewers = [
        { u_id: 'client-2', role: ROLES.CLIENT },
        providerViewer,
        adminViewer,
      ];
      for (const viewer of viewers) {
        mockProviderRepo.search.mock.mockImplementationOnce(async () => ({
          items: [makeProviderRecord()],
          total: 1,
        }));
        mockPostRepo.findById.mock.mockImplementationOnce(async () => ({
          post_id: postId,
          posted_by: 'client-1',
          status: JobPostStatus.OPEN,
        }));

        const res = await providerService.searchProviders(viewer, { page: 1, limit: 20, forPost: postId });
        assert.equal('alreadyInvited' in res.items[0], false);
        assert.equal('permissions' in res.items[0], false);
      }
      assert.equal(mockInvitationRepo.listProviderIdsForPost.mock.callCount(), 0);
      assert.equal(mockApplicationRepo.listProviderIdsForPost.mock.callCount(), 0);
    });
  });

  describe('updateMyProfile', () => {
    it('rejects worker fields on a contracting company with 400', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () =>
        makeProviderRecord({
          worker: null,
          contractingCompany: { name: 'BuildCo', rep_title: 'CEO', found_at: null },
        })
      );

      await assert.rejects(
        () => providerService.updateMyProfile(providerViewer, { hourly_rate: 200 }),
        (err) => err.statusCode === 400 && /only be set for workers/i.test(err.message)
      );
    });

    it('rejects company fields on a worker with 400', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () => makeProviderRecord());

      await assert.rejects(
        () => providerService.updateMyProfile(providerViewer, { name: 'BuildCo' }),
        (err) => err.statusCode === 400 && /contracting companies/i.test(err.message)
      );
    });
  });

  describe('docs (listDocs, getDocFile, uploadDocs, deleteDoc)', () => {
    it('restricts listDocs and getDocFile to admins (403 for non-admins)', async () => {
      await assert.rejects(
        () => providerService.listDocs(providerViewer, 'prov-1'),
        (err) => err.statusCode === 403
      );
      await assert.rejects(
        () => providerService.getDocFile(providerViewer, 'prov-1', 'doc-1'),
        (err) => err.statusCode === 403
      );

      mockProviderRepo.listDocs.mock.mockImplementationOnce(async () => [
        { id: 'doc-1', provider_id: 'prov-1', file_url: 'provider-docs/a.pdf', uploaded_at: new Date() },
      ]);
      const docs = await providerService.listDocs(adminViewer, 'prov-1');
      assert.equal(docs[0].downloadUrl, '/api/v1/providers/prov-1/docs/doc-1/file');
      assert.equal('file_url' in docs[0], false);

      mockProviderRepo.findDoc.mock.mockImplementationOnce(async () => ({
        id: 'doc-1',
        provider_id: 'prov-1',
        file_url: 'provider-docs/a.pdf',
      }));
      mockStorage.signedReadUrl.mock.mockImplementationOnce(async () => 'https://signed.test/a.pdf');
      const url = await providerService.getDocFile(adminViewer, 'prov-1', 'doc-1');
      assert.equal(url, 'https://signed.test/a.pdf');
    });

    it('resets REJECTED provider to PENDING on upload and keeps APPROVED unchanged', async () => {
      const files = [{ buffer: Buffer.from('pdf'), originalname: 'id.pdf', mimetype: 'application/pdf' }];

      // Case 1: REJECTED -> resets to PENDING
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () =>
        makeProviderRecord({ doc_status: ProviderDocStatus.REJECTED })
      );
      mockStorage.saveFile.mock.mockImplementationOnce(async () => ({ key: 'provider-docs/1.pdf' }));
      mockProviderRepo.createDocs.mock.mockImplementationOnce(async () => [
        { id: 'doc-1', uploaded_at: new Date() },
      ]);
      mockProviderRepo.updateDocStatus.mock.mockImplementationOnce(async () => 1);

      await providerService.uploadDocs(providerViewer, files);
      assert.equal(mockProviderRepo.updateDocStatus.mock.callCount(), 1);
      assert.equal(
        mockProviderRepo.updateDocStatus.mock.calls[0].arguments[1].doc_status,
        ProviderDocStatus.PENDING
      );

      // Case 2: APPROVED -> stays APPROVED (updateDocStatus not called)
      mockProviderRepo.updateDocStatus.mock.resetCalls();
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () =>
        makeProviderRecord({ doc_status: ProviderDocStatus.APPROVED })
      );
      mockStorage.saveFile.mock.mockImplementationOnce(async () => ({ key: 'provider-docs/2.pdf' }));
      mockProviderRepo.createDocs.mock.mockImplementationOnce(async () => [
        { id: 'doc-2', uploaded_at: new Date() },
      ]);

      await providerService.uploadDocs(providerViewer, files);
      assert.equal(mockProviderRepo.updateDocStatus.mock.callCount(), 0);
    });

    it('cleans up saved storage files when the DB write throws', async () => {
      const files = [{ buffer: Buffer.from('pdf'), originalname: 'id.pdf', mimetype: 'application/pdf' }];
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () =>
        makeProviderRecord({ doc_status: ProviderDocStatus.PENDING })
      );
      mockStorage.saveFile.mock.mockImplementationOnce(async () => ({ key: 'provider-docs/rollback.pdf' }));
      mockProviderRepo.createDocs.mock.mockImplementationOnce(async () => {
        throw new Error('DB connection lost');
      });
      mockStorage.deleteFiles.mock.mockImplementationOnce(async () => []);

      await assert.rejects(() => providerService.uploadDocs(providerViewer, files), /DB connection lost/);
      assert.equal(mockStorage.deleteFiles.mock.callCount(), 1);
      assert.deepEqual(mockStorage.deleteFiles.mock.calls[0].arguments, [
        ['provider-docs/rollback.pdf'],
        STORAGE.VISIBILITY.PRIVATE,
      ]);
    });

    it('blocks deleteDoc with 409 when provider is APPROVED', async () => {
      mockProviderRepo.findDoc.mock.mockImplementationOnce(async () => ({
        id: 'doc-1',
        provider_id: 'prov-1',
        file_url: 'provider-docs/a.pdf',
      }));
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () =>
        makeProviderRecord({ doc_status: ProviderDocStatus.APPROVED })
      );

      await assert.rejects(
        () => providerService.deleteDoc(providerViewer, 'doc-1'),
        (err) => err.statusCode === 409 && /cannot be deleted after approval/i.test(err.message)
      );
      assert.equal(mockProviderRepo.deleteDoc.mock.callCount(), 0);
    });
  });

  describe('changeDocStatus', () => {
    it('sets verified_by_admin_id + verified_at and notifies provider on APPROVED', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(
        async () =>
          makeProviderRecord({
            doc_status: ProviderDocStatus.PENDING,
            verified_by_admin_id: null,
            verified_at: null,
          }),
        0
      );
      mockProviderRepo.updateDocStatus.mock.mockImplementationOnce(async () => 1);
      mockNotifications.notify.mock.mockImplementationOnce(async () => ({}));
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(
        async () => makeProviderRecord({ doc_status: ProviderDocStatus.APPROVED }),
        1
      );

      const updated = await providerService.changeDocStatus(adminViewer, 'prov-1', {
        status: ProviderDocStatus.APPROVED,
      });

      assert.equal(updated.doc_status, ProviderDocStatus.APPROVED);
      const updateArgs = mockProviderRepo.updateDocStatus.mock.calls[0].arguments[1];
      assert.equal(updateArgs.verified_by_admin_id, 'admin-1');
      assert.ok(updateArgs.verified_at instanceof Date);
      assert.equal(mockNotifications.notify.mock.calls[0].arguments[0].type, NotificationType.DOC_STATUS);
    });

    it('throws 409 on concurrent status change (updateDocStatus returns 0)', async () => {
      mockProviderRepo.findProfileById.mock.mockImplementationOnce(async () =>
        makeProviderRecord({ doc_status: ProviderDocStatus.PENDING })
      );
      mockProviderRepo.updateDocStatus.mock.mockImplementationOnce(async () => 0);

      await assert.rejects(
        () =>
          providerService.changeDocStatus(adminViewer, 'prov-1', {
            status: ProviderDocStatus.APPROVED,
          }),
        (err) => err.statusCode === 409 && /changed by someone else/i.test(err.message)
      );
      assert.equal(mockNotifications.notify.mock.callCount(), 0);
    });
  });
});
