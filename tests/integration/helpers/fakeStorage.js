// In-memory S3 stub for integration tests (CI runs PostgreSQL in a container, not on Neon).
// Sets dummy AWS_* / STORAGE_* variables BEFORE importing src/config/storage.js so local presigning works.
import { mock } from 'node:test';

export async function setupFakeStorage() {
  process.env.AWS_ACCESS_KEY_ID ||= 'test-access-key';
  process.env.AWS_SECRET_ACCESS_KEY ||= 'test-secret-key';
  process.env.AWS_ENDPOINT_URL_S3 ||= 'https://storage.test.local';
  process.env.AWS_REGION ||= 'us-east-2';
  process.env.STORAGE_PUBLIC_BUCKET ||= 'shatably-public';
  process.env.STORAGE_PRIVATE_BUCKET ||= 'shatably-private';
  process.env.STORAGE_SIGNED_URL_TTL_SECONDS ||= '300';

  const { s3Client } = await import('../../../src/config/storage.js');
  const store = new Map();

  const sendMock = mock.method(s3Client, 'send', async (command) => {
    const name = command.constructor?.name;
    const { Bucket, Key, Body, ContentType } = command.input ?? {};
    const fullKey = `${Bucket}/${Key}`;

    if (name === 'PutObjectCommand') {
      store.set(fullKey, { Body, ContentType });
      return {};
    }
    if (name === 'DeleteObjectCommand') {
      store.delete(fullKey);
      return {};
    }
    if (name === 'GetObjectCommand') {
      if (!store.has(fullKey)) {
        const err = new Error('NoSuchKey');
        err.name = 'NoSuchKey';
        throw err;
      }
      return store.get(fullKey);
    }
    return {};
  });

  return {
    store,
    sendMock,
    reset() {
      store.clear();
      sendMock.mock.resetCalls();
    },
    restore() {
      store.clear();
      sendMock.mock.restore();
    },
  };
}
