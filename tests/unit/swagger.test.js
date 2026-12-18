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
  it('parses docs/yaml/**/*.yaml with failOnErrors and documents all auth, users, providers, posts, applications, invitations, contracts, payments, reviews, portfolio, notifications, chats, and admin routes', () => {
    const spec = swaggerJsdoc({ ...swaggerOptions, failOnErrors: true });

    assert.equal(spec.openapi, '3.0.0');
    assert.ok(spec.components?.securitySchemes?.cookieAuth);
    assert.ok(spec.components?.securitySchemes?.refreshCookieAuth);

    const expectedRoutes = [
      ['post', '/api/v1/auth/signup/client'],
      ['post', '/api/v1/auth/signup/provider'],
      ['post', '/api/v1/auth/login'],
      ['post', '/api/v1/auth/refresh'],
      ['post', '/api/v1/auth/logout'],
      ['get', '/api/v1/auth/me'],
      ['post', '/api/v1/auth/request-password-reset'],
      ['post', '/api/v1/auth/reset-password'],
      ['post', '/api/v1/auth/change-password'],
      ['patch', '/api/v1/users/me'],
      ['delete', '/api/v1/users/me'],
      ['get', '/api/v1/users'],
      ['get', '/api/v1/users/{userId}'],
      ['patch', '/api/v1/users/{userId}/status'],
      ['get', '/api/v1/providers'],
      ['get', '/api/v1/providers/{providerId}'],
      ['patch', '/api/v1/providers/me'],
      ['post', '/api/v1/providers/me/docs'],
      ['delete', '/api/v1/providers/me/docs/{docId}'],
      ['get', '/api/v1/providers/{providerId}/docs'],
      ['get', '/api/v1/providers/{providerId}/docs/{docId}/file'],
      ['patch', '/api/v1/providers/{providerId}/doc-status'],
      ['get', '/api/v1/posts'],
      ['post', '/api/v1/posts'],
      ['get', '/api/v1/posts/recommended'],
      ['get', '/api/v1/posts/{postId}'],
      ['patch', '/api/v1/posts/{postId}'],
      ['patch', '/api/v1/posts/{postId}/status'],
      ['post', '/api/v1/posts/{postId}/photos'],
      ['delete', '/api/v1/posts/{postId}/photos/{photoId}'],
      ['post', '/api/v1/posts/{postId}/applications'],
      ['post', '/api/v1/posts/{postId}/invitations'],
      ['get', '/api/v1/applications'],
      ['get', '/api/v1/applications/{appId}'],
      ['patch', '/api/v1/applications/{appId}'],
      ['patch', '/api/v1/applications/{appId}/status'],
      ['get', '/api/v1/invitations'],
      ['patch', '/api/v1/invitations/{invId}/status'],
      ['delete', '/api/v1/invitations/{invId}'],
      ['get', '/api/v1/contracts'],
      ['get', '/api/v1/contracts/{contractId}'],
      ['patch', '/api/v1/contracts/{contractId}/status'],
      ['patch', '/api/v1/contracts/{contractId}/milestones/{milestoneId}/status'],
      ['get', '/api/v1/payments'],
      ['post', '/api/v1/payments/{paymentId}/verification'],
      ['get', '/api/v1/payments/{paymentId}/verification'],
      ['patch', '/api/v1/payments/{paymentId}/status'],
      ['post', '/api/v1/contracts/{contractId}/review'],
      ['get', '/api/v1/reviews'],
      ['patch', '/api/v1/reviews/{reviewId}'],
      ['patch', '/api/v1/reviews/{reviewId}/status'],
      ['get', '/api/v1/providers/{providerId}/portfolio'],
      ['post', '/api/v1/providers/me/portfolio'],
      ['patch', '/api/v1/providers/me/portfolio/{pid}'],
      ['delete', '/api/v1/providers/me/portfolio/{pid}'],
      ['post', '/api/v1/providers/me/portfolio/{pid}/images'],
      ['delete', '/api/v1/providers/me/portfolio/{pid}/images/{imageId}'],
      ['get', '/api/v1/notifications'],
      ['get', '/api/v1/notifications/unread-count'],
      ['patch', '/api/v1/notifications/{notificationId}/read'],
      ['get', '/api/v1/chats'],
      ['post', '/api/v1/chats'],
      ['get', '/api/v1/chats/{chatId}/messages'],
      ['post', '/api/v1/chats/{chatId}/messages'],
      ['patch', '/api/v1/chats/{chatId}/read'],
      ['get', '/api/v1/admin/admins'],
      ['post', '/api/v1/admin/admins'],
      ['delete', '/api/v1/admin/admins/{adminId}'],
      ['patch', '/api/v1/admin/admins/{adminId}/role'],
      ['get', '/api/v1/admin/stats'],
      ['get', '/api/v1/admin/reports/{type}'],
    ];

    for (const [method, path] of expectedRoutes) {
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
