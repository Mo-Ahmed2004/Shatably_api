import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import swaggerJsdoc from 'swagger-jsdoc';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

let app;
let swaggerOptions;
let server;
let baseUrl;

before(async () => {
  ({ swaggerOptions } = await import('../../src/config/Swagger.js'));
  ({ default: app } = await import('../../src/app.js'));

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('Swagger / OpenAPI documentation', () => {
  it('parses docs/yaml/**/*.yaml with failOnErrors and documents all 9 auth routes', () => {
    const spec = swaggerJsdoc({ ...swaggerOptions, failOnErrors: true });

    assert.equal(spec.openapi, '3.0.0');
    assert.ok(spec.components?.securitySchemes?.cookieAuth);
    assert.ok(spec.components?.securitySchemes?.refreshCookieAuth);

    const expectedAuthRoutes = [
      ['post', '/api/v1/auth/signup/client'],
      ['post', '/api/v1/auth/signup/provider'],
      ['post', '/api/v1/auth/login'],
      ['post', '/api/v1/auth/refresh'],
      ['post', '/api/v1/auth/logout'],
      ['get', '/api/v1/auth/me'],
      ['post', '/api/v1/auth/request-password-reset'],
      ['post', '/api/v1/auth/reset-password'],
      ['post', '/api/v1/auth/change-password'],
    ];

    for (const [method, path] of expectedAuthRoutes) {
      const operation = spec.paths?.[path]?.[method];
      assert.ok(operation, `Missing ${method.toUpperCase()} OpenAPI definition for ${path}`);
      assert.ok(operation.responses, `Missing responses for ${path}`);
    }
  });

  it('serves Swagger UI at /api-docs/ and OpenAPI JSON at /api-docs.json', async () => {
    const uiRes = await fetch(`${baseUrl}/api-docs/`);
    const uiHtml = await uiRes.text();
    assert.equal(uiRes.status, 200);
    assert.match(uiHtml, /Swagger UI/i);

    const jsonRes = await fetch(`${baseUrl}/api-docs.json`);
    const spec = await jsonRes.json();
    assert.equal(jsonRes.status, 200);
    assert.equal(spec.openapi, '3.0.0');
    assert.ok(spec.paths['/api/v1/auth/login']);
  });
});
