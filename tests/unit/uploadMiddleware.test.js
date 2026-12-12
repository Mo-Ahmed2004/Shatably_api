import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { uploadImage, uploadDocs } from '../../src/middlewares/uploadMiddleware.js';
import globalError from '../../src/middlewares/errorHandlingMiddleware.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

let server;
let baseUrl;

before(async () => {
  const app = express();
  app.use((req, res, next) => {
    req.log = { warn() {}, error() {}, info() {}, debug() {} };
    next();
  });

  app.post('/image', uploadImage('photo'), (req, res) => {
    res.status(200).json({
      status: 'success',
      data: {
        size: req.file?.buffer?.length ?? 0,
        mimetype: req.file?.mimetype,
      },
    });
  });

  app.post('/docs', uploadDocs('docs', 2), (req, res) => {
    res.status(200).json({
      status: 'success',
      data: { count: req.files?.length ?? 0 },
    });
  });

  app.use(globalError);

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('uploadMiddleware + Multer error normalizer', () => {
  it('accepts a valid image into memoryStorage (req.file.buffer)', async () => {
    const form = new FormData();
    form.append('photo', new Blob([Buffer.from('png-bytes')], { type: 'image/png' }), 'pic.png');

    const res = await fetch(`${baseUrl}/image`, { method: 'POST', body: form });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.data.size, 9);
    assert.equal(body.data.mimetype, 'image/png');
  });

  it('rejects an unsupported MIME type with 400 and allowed list', async () => {
    const form = new FormData();
    form.append('photo', new Blob(['hello'], { type: 'text/plain' }), 'notes.txt');

    const res = await fetch(`${baseUrl}/image`, { method: 'POST', body: form });
    const body = await res.json();

    assert.equal(res.status, 400);
    assert.match(body.message, /^Unsupported file type\. Allowed: /);
    assert.match(body.message, /image\/jpeg/);
  });

  it('normalizes LIMIT_FILE_SIZE to 400 "File is too large"', async () => {
    const oversized = Buffer.alloc(5 * 1024 * 1024 + 1024, 0x61); // > 5 MB
    const form = new FormData();
    form.append('photo', new Blob([oversized], { type: 'image/jpeg' }), 'huge.jpg');

    const res = await fetch(`${baseUrl}/image`, { method: 'POST', body: form });
    const body = await res.json();

    assert.equal(res.status, 400);
    assert.equal(body.message, 'File is too large');
  });

  it('normalizes LIMIT_UNEXPECTED_FILE (too many files) to 400', async () => {
    const form = new FormData();
    form.append('docs', new Blob(['1'], { type: 'application/pdf' }), 'a.pdf');
    form.append('docs', new Blob(['2'], { type: 'application/pdf' }), 'b.pdf');
    form.append('docs', new Blob(['3'], { type: 'application/pdf' }), 'c.pdf');

    const res = await fetch(`${baseUrl}/docs`, { method: 'POST', body: form });
    const body = await res.json();

    assert.equal(res.status, 400);
    assert.equal(body.message, 'Too many files or unexpected file field');
  });
});
