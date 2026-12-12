import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { JobPostStatus, trade_types } from '@prisma/client';
import { ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockPostService = {
  listPosts: mock.fn(),
  listRecommended: mock.fn(),
  createPost: mock.fn(),
  getPost: mock.fn(),
  updatePost: mock.fn(),
  changeStatus: mock.fn(),
  addPhotos: mock.fn(),
  deletePhoto: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/posts.js', { exports: mockPostService });

  const { default: app } = await import('../../src/app.js');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const authCookie = (sub, role) => `accessToken=${signAccessToken({ sub, role })}`;

describe('Posts HTTP Routes (/api/v1/posts)', () => {
  const clientId = '11111111-1111-4111-8111-111111111111';
  const providerId = '22222222-2222-4222-8222-222222222222';
  const adminId = '33333333-3333-4333-8333-333333333333';
  const postId = '44444444-4444-4444-8444-444444444444';
  const photoId = '55555555-5555-4555-8555-555555555555';

  const clientCookie = () => authCookie(clientId, ROLES.CLIENT);
  const providerCookie = () => authCookie(providerId, ROLES.PROVIDER);

  beforeEach(() => {
    Object.values(mockPostService).forEach((fn) => fn.mock.resetCalls());
  });

  it('returns 401 without a cookie', async () => {
    const res = await fetch(`${baseUrl}/api/v1/posts`);
    assert.equal(res.status, 401);
    assert.equal(mockPostService.listPosts.mock.callCount(), 0);
  });

  it('passes the viewer and the validated query to listPosts', async () => {
    mockPostService.listPosts.mock.mockImplementationOnce(async () => ({
      items: [],
      meta: { page: 2, limit: 5, total: 0, pages: 0 },
    }));

    const res = await fetch(`${baseUrl}/api/v1/posts?page=2&limit=5&trade=${trade_types.PLUMBING}`, {
      headers: { Cookie: providerCookie() },
    });
    assert.equal(res.status, 200);

    const [viewer, query] = mockPostService.listPosts.mock.calls[0].arguments;
    assert.deepEqual(viewer, { u_id: providerId, role: ROLES.PROVIDER });
    assert.equal(query.page, 2);
    assert.equal(query.trade, trade_types.PLUMBING);
  });

  it('returns 400 when minBudget is greater than maxBudget', async () => {
    const res = await fetch(`${baseUrl}/api/v1/posts?minBudget=500&maxBudget=100`, {
      headers: { Cookie: clientCookie() },
    });
    assert.equal(res.status, 400);
  });

  it('routes /recommended to listRecommended (not treated as a postId) and is provider-only', async () => {
    mockPostService.listRecommended.mock.mockImplementationOnce(async () => ({ items: [] }));

    const okRes = await fetch(`${baseUrl}/api/v1/posts/recommended`, {
      headers: { Cookie: providerCookie() },
    });
    assert.equal(okRes.status, 200);
    assert.equal(mockPostService.listRecommended.mock.callCount(), 1);
    assert.equal(mockPostService.getPost.mock.callCount(), 0);

    const clientRes = await fetch(`${baseUrl}/api/v1/posts/recommended`, {
      headers: { Cookie: clientCookie() },
    });
    assert.equal(clientRes.status, 403);
  });

  it('returns 400 on an invalid postId UUID', async () => {
    const res = await fetch(`${baseUrl}/api/v1/posts/not-a-uuid`, {
      headers: { Cookie: clientCookie() },
    });
    assert.equal(res.status, 400);
    assert.equal(mockPostService.getPost.mock.callCount(), 0);
  });

  it('forbids providers from creating posts (403)', async () => {
    const res = await fetch(`${baseUrl}/api/v1/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: providerCookie() },
      body: JSON.stringify({ title: 'x' }),
    });
    assert.equal(res.status, 403);
    assert.equal(mockPostService.createPost.mock.callCount(), 0);
  });

  it('parses a multipart create (fields + JSON trades + photos) and reaches the service', async () => {
    mockPostService.createPost.mock.mockImplementationOnce(async () => ({ post_id: postId }));

    const form = new FormData();
    form.append('title', 'Renovate bathroom');
    form.append('property_type', 'Villa');
    form.append('location', 'Giza');
    form.append('budget', '20000');
    form.append('trades', JSON.stringify([{ type: trade_types.TILING, count: 2 }]));
    form.append('photos', new Blob(['png-1'], { type: 'image/png' }), 'one.png');
    form.append('photos', new Blob(['png-2'], { type: 'image/jpeg' }), 'two.jpg');

    const res = await fetch(`${baseUrl}/api/v1/posts`, {
      method: 'POST',
      headers: { Cookie: clientCookie() },
      body: form,
    });
    assert.equal(res.status, 201);
    const json = await res.json();
    assert.equal(json.data.post.post_id, postId);

    const [viewer, body, files] = mockPostService.createPost.mock.calls[0].arguments;
    assert.equal(viewer.u_id, clientId);
    assert.equal(body.budget, 20000);
    assert.deepEqual(body.trades, [{ type: trade_types.TILING, count: 2 }]);
    assert.equal(files.length, 2);
    assert.equal(files[0].originalname, 'one.png');
  });

  it('returns 400 (not 500) for malformed multipart trades JSON', async () => {
    const form = new FormData();
    form.append('title', 'Renovate bathroom');
    form.append('property_type', 'Villa');
    form.append('location', 'Giza');
    form.append('trades', '[{"type": TILING');

    const res = await fetch(`${baseUrl}/api/v1/posts`, {
      method: 'POST',
      headers: { Cookie: clientCookie() },
      body: form,
    });
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.match(JSON.stringify(json), /Trades must be valid JSON/);
    assert.equal(mockPostService.createPost.mock.callCount(), 0);
  });

  it('rejects unsupported photo types with 400', async () => {
    const form = new FormData();
    form.append('photos', new Blob(['%PDF'], { type: 'application/pdf' }), 'doc.pdf');

    const res = await fetch(`${baseUrl}/api/v1/posts`, {
      method: 'POST',
      headers: { Cookie: clientCookie() },
      body: form,
    });
    assert.equal(res.status, 400);
  });

  it('restricts PATCH /:postId to clients and validates the body', async () => {
    const providerRes = await fetch(`${baseUrl}/api/v1/posts/${postId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: providerCookie() },
      body: JSON.stringify({ title: 'x' }),
    });
    assert.equal(providerRes.status, 403);

    const emptyRes = await fetch(`${baseUrl}/api/v1/posts/${postId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: clientCookie() },
      body: JSON.stringify({}),
    });
    assert.equal(emptyRes.status, 400);

    mockPostService.updatePost.mock.mockImplementationOnce(async () => ({ post_id: postId }));
    const okRes = await fetch(`${baseUrl}/api/v1/posts/${postId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: clientCookie() },
      body: JSON.stringify({ title: 'New title' }),
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(mockPostService.updatePost.mock.calls[0].arguments.slice(1), [
      postId,
      { title: 'New title' },
    ]);
  });

  it('lets clients and admins (not providers) change status, and validates the status value', async () => {
    const providerRes = await fetch(`${baseUrl}/api/v1/posts/${postId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: providerCookie() },
      body: JSON.stringify({ status: JobPostStatus.CANCELLED }),
    });
    assert.equal(providerRes.status, 403);

    const badRes = await fetch(`${baseUrl}/api/v1/posts/${postId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: clientCookie() },
      body: JSON.stringify({ status: 'DELETED' }),
    });
    assert.equal(badRes.status, 400);

    mockPostService.changeStatus.mock.mockImplementationOnce(async () => ({
      post_id: postId,
      status: JobPostStatus.BANNED,
    }));
    const adminRes = await fetch(`${baseUrl}/api/v1/posts/${postId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie(adminId, ROLES.ADMIN) },
      body: JSON.stringify({ status: JobPostStatus.BANNED, reason: 'Spam' }),
    });
    assert.equal(adminRes.status, 200);
    assert.deepEqual(mockPostService.changeStatus.mock.calls[0].arguments[2], {
      status: JobPostStatus.BANNED,
      reason: 'Spam',
    });
  });

  it('wires photo upload (201) and delete (204) for clients only', async () => {
    mockPostService.addPhotos.mock.mockImplementationOnce(async () => ({ post_id: postId }));
    const form = new FormData();
    form.append('photos', new Blob(['png'], { type: 'image/png' }), 'p.png');

    const addRes = await fetch(`${baseUrl}/api/v1/posts/${postId}/photos`, {
      method: 'POST',
      headers: { Cookie: clientCookie() },
      body: form,
    });
    assert.equal(addRes.status, 201);
    assert.equal(mockPostService.addPhotos.mock.calls[0].arguments[2].length, 1);

    mockPostService.deletePhoto.mock.mockImplementationOnce(async () => undefined);
    const delRes = await fetch(`${baseUrl}/api/v1/posts/${postId}/photos/${photoId}`, {
      method: 'DELETE',
      headers: { Cookie: clientCookie() },
    });
    assert.equal(delRes.status, 204);
    assert.deepEqual(mockPostService.deletePhoto.mock.calls[0].arguments.slice(1), [postId, photoId]);

    const badPhotoRes = await fetch(`${baseUrl}/api/v1/posts/${postId}/photos/nope`, {
      method: 'DELETE',
      headers: { Cookie: clientCookie() },
    });
    assert.equal(badPhotoRes.status, 400);

    const providerRes = await fetch(`${baseUrl}/api/v1/posts/${postId}/photos/${photoId}`, {
      method: 'DELETE',
      headers: { Cookie: providerCookie() },
    });
    assert.equal(providerRes.status, 403);
  });
});
