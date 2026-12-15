import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ContractStatus, ProviderDocStatus, UserStatus } from '@prisma/client';
import { ROLES, STORAGE, UPLOADS } from '../../src/utils/constants.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const mockPortfolioRepo = {
  listForProvider: mock.fn(),
  findWithOwner: mock.fn(),
  countImages: mock.fn(),
  findImage: mock.fn(),
  create: mock.fn(),
  update: mock.fn(),
  remove: mock.fn(),
  addImages: mock.fn(),
  deleteImage: mock.fn(),
};
const mockContractRepo = { findForProvider: mock.fn() };
const mockProviderRepo = { findProfileById: mock.fn() };
const mockStorage = {
  saveFiles: mock.fn(async () => []),
  deleteFile: mock.fn(async () => {}),
  deleteFiles: mock.fn(async () => []),
  publicUrl: mock.fn((key) => `https://storage.test/shatably-public/${key}`),
};

let portfolioService;

before(async () => {
  mock.module('../../src/repositories/portfolio.js', { exports: mockPortfolioRepo });
  mock.module('../../src/repositories/contracts.js', { exports: mockContractRepo });
  mock.module('../../src/repositories/providers.js', { exports: mockProviderRepo });
  mock.module('../../src/utils/storage.js', { exports: mockStorage });

  portfolioService = await import('../../src/services/portfolio.js');
});

const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
const otherProvider = { u_id: 'prov-2', role: ROLES.PROVIDER };
const client = { u_id: 'client-1', role: ROLES.CLIENT };
const PUBLIC = STORAGE.VISIBILITY.PUBLIC;

const makeFiles = (n) =>
  Array.from({ length: n }, (_, i) => ({
    buffer: Buffer.from('img'),
    originalname: `${i}.png`,
    mimetype: 'image/png',
  }));

const makeItem = (overrides = {}) => ({
  pid: 'item-1',
  title: 'Kitchen',
  description: null,
  images: [
    { id: 'img-1', image_url: 'portfolio/1.png' },
    { id: 'img-2', image_url: 'portfolio/2.png' },
  ],
  contractPortfolio: {
    contract_id: 'contract-1',
    contract: { application: { provider_id: provider.u_id } },
  },
  ...overrides,
});

const completedContract = {
  c_id: 'contract-1',
  status: ContractStatus.COMPLETED,
  contractPortfolio: null,
};
const body = { contract_id: 'contract-1', title: 'Kitchen', description: 'New pipes' };

const is404 = (err) => err.statusCode === 404;
const returnsOnce = (fn, value) => fn.mock.mockImplementationOnce(async () => value);
const throwsOnce = (fn) =>
  fn.mock.mockImplementationOnce(async () => {
    throw new Error('DB connection lost');
  });

describe('portfolioService', () => {
  beforeEach(() => {
    [mockPortfolioRepo, mockContractRepo, mockProviderRepo, mockStorage].forEach((group) =>
      Object.values(group).forEach((fn) => fn.mock.resetCalls())
    );
  });

  describe('listPortfolio', () => {
    const profile = (doc_status) => ({
      u_id: provider.u_id,
      doc_status,
      user: { u_id: provider.u_id, status: UserStatus.ACTIVE },
    });

    it('returns items with public image URLs, never the stored key or owner data', async () => {
      returnsOnce(mockProviderRepo.findProfileById, profile(ProviderDocStatus.APPROVED));
      returnsOnce(mockPortfolioRepo.listForProvider, [makeItem()]);

      assert.deepEqual(await portfolioService.listPortfolio(client, 'prov-1'), [
        {
          pid: 'item-1',
          contract_id: 'contract-1',
          title: 'Kitchen',
          description: null,
          images: [
            { id: 'img-1', url: 'https://storage.test/shatably-public/portfolio/1.png' },
            { id: 'img-2', url: 'https://storage.test/shatably-public/portfolio/2.png' },
          ],
        },
      ]);
    });

    it('hides an unverified provider (404) from others but not from themself', async () => {
      returnsOnce(mockProviderRepo.findProfileById, profile(ProviderDocStatus.PENDING));
      await assert.rejects(() => portfolioService.listPortfolio(client, 'prov-1'), is404);
      assert.equal(mockPortfolioRepo.listForProvider.mock.callCount(), 0);

      returnsOnce(mockProviderRepo.findProfileById, profile(ProviderDocStatus.PENDING));
      returnsOnce(mockPortfolioRepo.listForProvider, []);
      assert.deepEqual(await portfolioService.listPortfolio(provider, 'prov-1'), []);
    });
  });

  describe('createItem', () => {
    it('stores images in the public portfolio folder and passes the keys to create', async () => {
      const keys = ['portfolio/1.png', 'portfolio/2.png'];
      returnsOnce(mockContractRepo.findForProvider, completedContract);
      returnsOnce(mockStorage.saveFiles, keys);
      returnsOnce(mockPortfolioRepo.create, makeItem());

      const item = await portfolioService.createItem(provider, body, makeFiles(2));

      assert.deepEqual(mockContractRepo.findForProvider.mock.calls[0].arguments, [
        'contract-1',
        'prov-1',
      ]);
      assert.deepEqual(mockStorage.saveFiles.mock.calls[0].arguments[1], {
        folder: STORAGE.FOLDERS.PORTFOLIO,
        visibility: PUBLIC,
      });
      assert.deepEqual(mockPortfolioRepo.create.mock.calls[0].arguments[0], {
        ...body,
        imageUrls: keys,
      });
      assert.equal(item.images.length, 2);
    });

    it("returns 404 for another provider's contract, before touching storage", async () => {
      returnsOnce(mockContractRepo.findForProvider, null);
      await assert.rejects(() => portfolioService.createItem(otherProvider, body, makeFiles(1)), is404);
      assert.equal(mockStorage.saveFiles.mock.callCount(), 0);
    });

    it('returns 409 for a contract that is not completed or already has an item', async () => {
      const cases = [
        [{ status: ContractStatus.ACTIVE }, 'Portfolio items can only be created from completed contracts'],
        [{ contractPortfolio: { pid: 'item-1' } }, 'This contract already has a portfolio item'],
      ];
      for (const [overrides, message] of cases) {
        returnsOnce(mockContractRepo.findForProvider, { ...completedContract, ...overrides });
        await assert.rejects(() => portfolioService.createItem(provider, body, makeFiles(1)), {
          statusCode: 409,
          message,
        });
      }
      assert.equal(mockStorage.saveFiles.mock.callCount(), 0);
    });

    it('rejects more than 10 images with 400', async () => {
      const files = makeFiles(UPLOADS.MAX_PORTFOLIO_IMAGES + 1);
      await assert.rejects(
        () => portfolioService.createItem(provider, body, files),
        (err) => err.statusCode === 400
      );
      assert.equal(mockStorage.saveFiles.mock.callCount(), 0);
    });

    it('deletes the uploaded objects when create throws', async () => {
      returnsOnce(mockContractRepo.findForProvider, completedContract);
      returnsOnce(mockStorage.saveFiles, ['portfolio/x.png']);
      throwsOnce(mockPortfolioRepo.create);

      await assert.rejects(
        () => portfolioService.createItem(provider, body, makeFiles(1)),
        /DB connection lost/
      );
      assert.deepEqual(mockStorage.deleteFiles.mock.calls[0].arguments, [['portfolio/x.png'], PUBLIC]);
    });
  });

  it('returns 404 to a non-owner and for a missing item on every write', async () => {
    const writes = [
      (viewer) => portfolioService.updateItem(viewer, 'item-1', { title: 'Mine' }),
      (viewer) => portfolioService.deleteItem(viewer, 'item-1'),
      (viewer) => portfolioService.addImages(viewer, 'item-1', makeFiles(1)),
      (viewer) => portfolioService.deleteImage(viewer, 'item-1', 'img-1'),
    ];
    for (const write of writes) {
      returnsOnce(mockPortfolioRepo.findWithOwner, makeItem());
      await assert.rejects(() => write(otherProvider), is404);
      returnsOnce(mockPortfolioRepo.findWithOwner, null);
      await assert.rejects(() => write(provider), is404);
    }

    const { update, remove, addImages, deleteImage } = mockPortfolioRepo;
    const { saveFiles, deleteFile, deleteFiles } = mockStorage;
    for (const fn of [update, remove, addImages, deleteImage, saveFiles, deleteFile, deleteFiles]) {
      assert.equal(fn.mock.callCount(), 0);
    }
  });

  describe('updateItem & deleteItem', () => {
    it('updates the title and description', async () => {
      returnsOnce(mockPortfolioRepo.findWithOwner, makeItem());
      returnsOnce(mockPortfolioRepo.update, makeItem({ title: 'New title' }));

      const item = await portfolioService.updateItem(provider, 'item-1', { title: 'New title' });
      assert.deepEqual(mockPortfolioRepo.update.mock.calls[0].arguments, [
        'item-1',
        { title: 'New title' },
      ]);
      assert.equal(item.title, 'New title');
    });

    it('deletes the item, then its stored objects', async () => {
      returnsOnce(mockPortfolioRepo.findWithOwner, makeItem());
      await portfolioService.deleteItem(provider, 'item-1');

      assert.deepEqual(mockPortfolioRepo.remove.mock.calls[0].arguments, ['item-1']);
      assert.deepEqual(mockStorage.deleteFiles.mock.calls[0].arguments, [
        ['portfolio/1.png', 'portfolio/2.png'],
        PUBLIC,
      ]);
    });

    it('keeps the stored objects when the DB delete fails', async () => {
      returnsOnce(mockPortfolioRepo.findWithOwner, makeItem());
      throwsOnce(mockPortfolioRepo.remove);
      await assert.rejects(() => portfolioService.deleteItem(provider, 'item-1'), /DB connection lost/);
      assert.equal(mockStorage.deleteFiles.mock.callCount(), 0);
    });
  });

  describe('addImages', () => {
    it('rejects an empty upload with 400', async () => {
      await assert.rejects(() => portfolioService.addImages(provider, 'item-1', []), {
        statusCode: 400,
        message: 'Upload at least one image',
      });
    });

    it('allows exactly 10 images in total', async () => {
      const keys = ['portfolio/3.png', 'portfolio/4.png'];
      mockPortfolioRepo.findWithOwner.mock.mockImplementationOnce(async () => makeItem(), 0);
      mockPortfolioRepo.findWithOwner.mock.mockImplementationOnce(async () => makeItem(), 1);
      returnsOnce(mockPortfolioRepo.countImages, 8);
      returnsOnce(mockStorage.saveFiles, keys);

      const item = await portfolioService.addImages(provider, 'item-1', makeFiles(2));
      assert.equal(item.pid, 'item-1');
      assert.deepEqual(mockPortfolioRepo.addImages.mock.calls[0].arguments, ['item-1', keys]);
    });

    it('rejects going past 10 images in total with 409, before touching storage', async () => {
      returnsOnce(mockPortfolioRepo.findWithOwner, makeItem());
      returnsOnce(mockPortfolioRepo.countImages, 8);
      await assert.rejects(() => portfolioService.addImages(provider, 'item-1', makeFiles(3)), {
        statusCode: 409,
        message: 'A portfolio item can have at most 10 images',
      });
      assert.equal(mockStorage.saveFiles.mock.callCount(), 0);
    });

    it('deletes the uploaded objects when the DB write throws', async () => {
      returnsOnce(mockPortfolioRepo.findWithOwner, makeItem());
      returnsOnce(mockPortfolioRepo.countImages, 2);
      returnsOnce(mockStorage.saveFiles, ['portfolio/y.png']);
      throwsOnce(mockPortfolioRepo.addImages);

      await assert.rejects(
        () => portfolioService.addImages(provider, 'item-1', makeFiles(1)),
        /DB connection lost/
      );
      assert.deepEqual(mockStorage.deleteFiles.mock.calls[0].arguments, [['portfolio/y.png'], PUBLIC]);
    });
  });

  describe('deleteImage', () => {
    it('deletes the row, then its stored object', async () => {
      returnsOnce(mockPortfolioRepo.findWithOwner, makeItem());
      returnsOnce(mockPortfolioRepo.findImage, {
        id: 'img-1',
        pid: 'item-1',
        image_url: 'portfolio/1.png',
      });

      await portfolioService.deleteImage(provider, 'item-1', 'img-1');
      assert.deepEqual(mockPortfolioRepo.deleteImage.mock.calls[0].arguments, ['img-1']);
      assert.deepEqual(mockStorage.deleteFile.mock.calls[0].arguments, ['portfolio/1.png', PUBLIC]);
    });

    it('returns 404 for an image of another item', async () => {
      returnsOnce(mockPortfolioRepo.findWithOwner, makeItem());
      returnsOnce(mockPortfolioRepo.findImage, {
        id: 'img-9',
        pid: 'item-other',
        image_url: 'portfolio/9.png',
      });

      await assert.rejects(() => portfolioService.deleteImage(provider, 'item-1', 'img-9'), is404);
      assert.equal(mockPortfolioRepo.deleteImage.mock.callCount(), 0);
      assert.equal(mockStorage.deleteFile.mock.callCount(), 0);
    });
  });
});
