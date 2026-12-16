import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

let app;
let getAllowedOrigins;
let server;
let baseUrl;
let savedClientUrl;
let savedCorsOrigins;

before(async () => {
  ({ getAllowedOrigins } = await import('../../src/config/cors.js'));
  ({ default: app } = await import('../../src/app.js'));

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  savedClientUrl = process.env.CLIENT_URL;
  savedCorsOrigins = process.env.CORS_ORIGINS;
});

afterEach(() => {
  if (savedClientUrl === undefined) delete process.env.CLIENT_URL;
  else process.env.CLIENT_URL = savedClientUrl;

  if (savedCorsOrigins === undefined) delete process.env.CORS_ORIGINS;
  else process.env.CORS_ORIGINS = savedCorsOrigins;
});

describe('CORS configuration', () => {
  it('merges CLIENT_URL and CORS_ORIGINS, strips trailing slashes, and deduplicates', () => {
    const origins = getAllowedOrigins({
      CLIENT_URL: 'https://shatably.vercel.app/',
      CORS_ORIGINS: ' http://localhost:5173/ , https://shatably.vercel.app , http://localhost:3000 ',
    });

    assert.deepEqual(origins, [
      'https://shatably.vercel.app',
      'http://localhost:5173',
      'http://localhost:3000',
    ]);
  });

  it('allows requests from CLIENT_URL and CORS_ORIGINS with credentials', async () => {
    process.env.CLIENT_URL = 'https://shatably.vercel.app';
    process.env.CORS_ORIGINS = 'http://localhost:5173';

    for (const origin of ['https://shatably.vercel.app', 'http://localhost:5173']) {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Origin: origin },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), origin);
      assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
    }
  });

  it('handles OPTIONS preflight requests for allowed origins', async () => {
    process.env.CLIENT_URL = 'http://localhost:5173';
    process.env.CORS_ORIGINS = '';

    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      },
    });

    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
  });

  it('rejects disallowed browser origins with 403', async () => {
    process.env.CLIENT_URL = 'http://localhost:5173';
    process.env.CORS_ORIGINS = '';

    const res = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });

    assert.equal(res.status, 403);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });

  it('allows requests with no Origin header', async () => {
    process.env.CLIENT_URL = 'http://localhost:5173';
    process.env.CORS_ORIGINS = '';

    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
  });
});

