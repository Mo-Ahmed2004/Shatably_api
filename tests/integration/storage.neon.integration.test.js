// Opt-in smoke test against a dedicated Neon Object Storage test branch.
// Skipped unless STORAGE_E2E=1 is set along with AWS_* / STORAGE_* env variables.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const enabled = process.env.STORAGE_E2E === '1';

describe('Neon Object Storage E2E smoke test', { skip: !enabled }, () => {
  it('uploads, presigns, fetches, and deletes an object on the private bucket', async () => {
    const { saveFile, signedReadUrl, deleteFile } = await import('../../src/utils/storage.js');
    const { STORAGE } = await import('../../src/utils/constants.js');

    const payload = Buffer.from(`shatably-e2e-${Date.now()}`);
    const { key } = await saveFile(payload, {
      folder: STORAGE.FOLDERS.PROVIDER_DOCS,
      originalName: 'smoke-test.txt',
      mimeType: 'text/plain',
      visibility: STORAGE.VISIBILITY.PRIVATE,
    });

    try {
      const url = await signedReadUrl(key);
      const res = await fetch(url);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), payload.toString());
    } finally {
      await deleteFile(key, STORAGE.VISIBILITY.PRIVATE);
    }
  });
});
