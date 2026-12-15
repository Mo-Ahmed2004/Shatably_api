import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.AWS_ENDPOINT_URL_S3 = 'https://br-test.storage.c-2.us-east-2.aws.neon.tech';
process.env.STORAGE_SIGNED_URL_TTL_SECONDS = '300';

const fakeSend = mock.fn(async () => ({}));
const fakeGetSignedUrl = mock.fn(async () => 'https://signed.example.test/object');

const fakeConfig = {
  s3Client: { send: fakeSend },
  BUCKETS: Object.freeze({
    public: 'shatably-public',
    private: 'shatably-private',
  }),
  assertStorageConfigured: mock.fn(),
};

let storage;
let STORAGE;

before(async () => {
  mock.module('../../src/config/storage.js', { exports: fakeConfig });
  mock.module('@aws-sdk/s3-request-presigner', {
    exports: { getSignedUrl: fakeGetSignedUrl },
  });

  storage = await import('../../src/utils/storage.js');
  ({ STORAGE } = await import('../../src/utils/constants.js'));
});

describe('utils/storage', () => {
  beforeEach(() => {
    fakeSend.mock.resetCalls();
    fakeGetSignedUrl.mock.resetCalls();
  });

  describe('saveFile', () => {
    it('selects bucket from visibility, generates UUID key under folder, and sets ContentType', async () => {
      const buffer = Buffer.from('fake-image-bytes');
      const { key } = await storage.saveFile(buffer, {
        folder: STORAGE.FOLDERS.POST_PHOTOS,
        originalName: 'My Secret Photo.PNG',
        mimeType: 'image/png',
        visibility: 'public',
      });

      assert.match(key, /^post-photos\/[0-9a-f-]{36}\.png$/);
      assert.equal(key.includes('Secret'), false);
      assert.equal(fakeSend.mock.callCount(), 1);

      const cmd = fakeSend.mock.calls[0].arguments[0];
      assert.equal(cmd.input.Bucket, 'shatably-public');
      assert.equal(cmd.input.Key, key);
      assert.equal(cmd.input.Body, buffer);
      assert.equal(cmd.input.ContentType, 'image/png');
    });

    it('uses the private bucket when visibility is private', async () => {
      const { key } = await storage.saveFile(Buffer.from('pdf'), {
        folder: STORAGE.FOLDERS.PROVIDER_DOCS,
        originalName: 'id-card.pdf',
        mimeType: 'application/pdf',
        visibility: 'private',
      });

      assert.match(key, /^provider-docs\/[0-9a-f-]{36}\.pdf$/);
      const cmd = fakeSend.mock.calls[0].arguments[0];
      assert.equal(cmd.input.Bucket, 'shatably-private');
    });

    it('throws on unknown visibility', async () => {
      await assert.rejects(
        () =>
          storage.saveFile(Buffer.from('x'), {
            folder: 'post-photos',
            originalName: 'a.png',
            mimeType: 'image/png',
            visibility: 'unlisted',
          }),
        /Unknown storage visibility/
      );
    });
  });

  describe('saveFiles', () => {
    const files = ['a.png', 'b.png'].map((originalname) => ({
      buffer: Buffer.from(originalname),
      originalname,
      mimetype: 'image/png',
    }));
    const target = { folder: 'portfolio', visibility: 'public' };

    it('stores every file and returns the keys in order', async () => {
      const keys = await storage.saveFiles(files, target);
      assert.equal(keys.length, 2);
      assert.deepEqual(
        fakeSend.mock.calls.map((call) => call.arguments[0].input.Key),
        keys
      );
    });

    it('removes the files already stored when a later one fails, then rethrows', async () => {
      fakeSend.mock.mockImplementationOnce(async () => {
        throw new Error('Neon temporarily unavailable');
      }, 1);

      await assert.rejects(() => storage.saveFiles(files, target), /Neon temporarily unavailable/);

      const commands = fakeSend.mock.calls.map((call) => call.arguments[0]);
      assert.equal(commands.length, 3); // put a, put b (fails), delete a
      assert.equal(commands[2].constructor.name, 'DeleteObjectCommand');
      assert.equal(commands[2].input.Key, commands[0].input.Key);
    });
  });

  describe('deleteFile & deleteFiles', () => {
    it('sends DeleteObjectCommand to the right bucket', async () => {
      await storage.deleteFile('post-photos/abc.jpg', 'public');
      assert.equal(fakeSend.mock.callCount(), 1);
      const cmd = fakeSend.mock.calls[0].arguments[0];
      assert.equal(cmd.input.Bucket, 'shatably-public');
      assert.equal(cmd.input.Key, 'post-photos/abc.jpg');
    });

    it('swallows and does not rethrow S3 delete errors', async () => {
      fakeSend.mock.mockImplementationOnce(async () => {
        throw new Error('Neon temporarily unavailable');
      });

      await assert.doesNotReject(() => storage.deleteFile('post-photos/abc.jpg', 'public'));
    });

    it('deleteFiles settles all keys even if one fails', async () => {
      fakeSend.mock.mockImplementationOnce(async () => {
        throw new Error('boom');
      });
      fakeSend.mock.mockImplementationOnce(async () => ({}));

      const results = await storage.deleteFiles(['a.jpg', 'b.jpg'], 'public');
      assert.equal(results.length, 2);
      assert.equal(fakeSend.mock.callCount(), 2);
    });
  });

  describe('publicUrl', () => {
    it('computes endpoint/public-bucket/key at read time', () => {
      assert.equal(
        storage.publicUrl('post-photos/123.webp'),
        'https://br-test.storage.c-2.us-east-2.aws.neon.tech/shatably-public/post-photos/123.webp'
      );
    });
  });

  describe('signedReadUrl', () => {
    it('signs a GetObjectCommand on the private bucket with STORAGE.SIGNED_URL_TTL_SECONDS', async () => {
      const url = await storage.signedReadUrl('provider-docs/123.pdf', {
        downloadName: 'license.pdf',
      });

      assert.equal(url, 'https://signed.example.test/object');
      assert.equal(fakeGetSignedUrl.mock.callCount(), 1);

      const [client, cmd, opts] = fakeGetSignedUrl.mock.calls[0].arguments;
      assert.equal(client, fakeConfig.s3Client);
      assert.equal(cmd.input.Bucket, 'shatably-private');
      assert.equal(cmd.input.Key, 'provider-docs/123.pdf');
      assert.equal(cmd.input.ResponseContentDisposition, 'attachment; filename="license.pdf"');
      assert.deepEqual(opts, { expiresIn: STORAGE.SIGNED_URL_TTL_SECONDS });
    });
  });

  describe('assertStorageConfigured', () => {
    it('exits with code 1 when any required storage env variable is missing', async () => {
      // Import the real config module via a query-busted URL to bypass the module mock
      const realConfig = await import('../../src/config/storage.js?real=1');
      const saved = {
        AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
        AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
        AWS_ENDPOINT_URL_S3: process.env.AWS_ENDPOINT_URL_S3,
        AWS_REGION: process.env.AWS_REGION,
        STORAGE_PUBLIC_BUCKET: process.env.STORAGE_PUBLIC_BUCKET,
        STORAGE_PRIVATE_BUCKET: process.env.STORAGE_PRIVATE_BUCKET,
      };
      delete process.env.AWS_ACCESS_KEY_ID;

      const exitMock = mock.method(process, 'exit', (code) => {
        throw new Error(`EXIT_${code}`);
      });

      try {
        assert.throws(() => realConfig.assertStorageConfigured(), /EXIT_1/);
        assert.equal(exitMock.mock.callCount(), 1);
      } finally {
        exitMock.mock.restore();
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });
  });
});
