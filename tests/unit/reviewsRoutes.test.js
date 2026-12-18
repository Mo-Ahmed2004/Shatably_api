import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ReviewStatus } from '@prisma/client';
import { ADMIN_ROLES, ROLES } from '../../src/utils/constants.js';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';

const mockReviewService = {
  formatReview: mock.fn(),
  recomputeProviderRating: mock.fn(),
  listReviews: mock.fn(),
  createReview: mock.fn(),
  updateReview: mock.fn(),
  changeReviewStatus: mock.fn(),
};

const mockAdminService = {
  getActiveAdmin: mock.fn(),
};

let server;
let baseUrl;

before(async () => {
  mock.module('../../src/services/reviews.js', { exports: mockReviewService });
  mock.module('../../src/services/admins.js', { exports: mockAdminService });

  const { default: app } = await import('../../src/app.js');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const userId = '11111111-1111-4111-8111-111111111111';
const contractId = '44444444-4444-4444-8444-444444444444';
const reviewId = '66666666-6666-4666-8666-666666666666';

const request = (path, { method = 'GET', role, body } = {}) =>
  fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: {
      ...(role && { Cookie: `accessToken=${signAccessToken({ sub: userId, role })}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

describe('Reviews HTTP Routes (/api/v1/reviews & /contracts/:contractId/review)', () => {
  beforeEach(() => {
    Object.values(mockReviewService).forEach((fn) => fn.mock.resetCalls());
    mockAdminService.getActiveAdmin.mock.resetCalls();
  });

  it('returns 401 without a cookie on every endpoint', async () => {
    const calls = [
      request('/reviews'),
      request(`/contracts/${contractId}/review`, { method: 'POST', body: { rating: 5 } }),
      request(`/reviews/${reviewId}`, { method: 'PATCH', body: { rating: 5 } }),
      request(`/reviews/${reviewId}/status`, {
        method: 'PATCH',
        body: { status: ReviewStatus.UNPUBLISHED },
      }),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 401);
  });

  it('GET /reviews validates the query (400) and returns the paginated envelope', async () => {
    assert.equal((await request('/reviews?providerId=bad', { role: ROLES.CLIENT })).status, 400);
    assert.equal((await request('/reviews?status=HIDDEN', { role: ROLES.CLIENT })).status, 400);

    const data = { items: [], meta: { page: 1, limit: 20, total: 0, pages: 0 } };
    mockReviewService.listReviews.mock.mockImplementationOnce(async () => data);
    const res = await request('/reviews?providerId=me', { role: ROLES.PROVIDER });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'success', data });
    assert.equal(mockReviewService.listReviews.mock.calls[0].arguments[1].providerId, 'me');
  });

  it('POST /contracts/:contractId/review is client-only, validated, and returns 201', async () => {
    const path = `/contracts/${contractId}/review`;
    for (const role of [ROLES.PROVIDER, ROLES.ADMIN]) {
      const res = await request(path, { method: 'POST', role, body: { rating: 5 } });
      assert.equal(res.status, 403);
    }
    for (const [badPath, rating] of [[path, 6], ['/contracts/bad-id/review', 5]]) {
      const res = await request(badPath, { method: 'POST', role: ROLES.CLIENT, body: { rating } });
      assert.equal(res.status, 400);
    }
    assert.equal(mockReviewService.createReview.mock.callCount(), 0);

    mockReviewService.createReview.mock.mockImplementationOnce(async () => ({ r_id: reviewId }));
    const res = await request(path, { method: 'POST', role: ROLES.CLIENT, body: { rating: '5' } });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).data.review.r_id, reviewId);

    const [viewer, id, body] = mockReviewService.createReview.mock.calls[0].arguments;
    assert.equal(viewer.u_id, userId);
    assert.equal(id, contractId);
    assert.deepEqual(body, { rating: 5 });
  });

  it('PATCH /reviews/:reviewId is client-only and rejects an empty body', async () => {
    const path = `/reviews/${reviewId}`;
    const asProvider = { method: 'PATCH', role: ROLES.PROVIDER, body: { rating: 1 } };
    assert.equal((await request(path, asProvider)).status, 403);
    assert.equal((await request(path, { method: 'PATCH', role: ROLES.CLIENT, body: {} })).status, 400);

    mockReviewService.updateReview.mock.mockImplementationOnce(async () => ({ rating: 4 }));
    const res = await request(path, { method: 'PATCH', role: ROLES.CLIENT, body: { rating: 4 } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.review.rating, 4);
    assert.equal(mockReviewService.updateReview.mock.calls[0].arguments[1], reviewId);
  });

  it('PATCH /reviews/:reviewId/status is for active admins only', async () => {
    const path = `/reviews/${reviewId}/status`;
    const body = { status: ReviewStatus.UNPUBLISHED };
    for (const role of [ROLES.CLIENT, ROLES.PROVIDER]) {
      assert.equal((await request(path, { method: 'PATCH', role, body })).status, 403);
    }

    mockAdminService.getActiveAdmin.mock.mockImplementationOnce(async () => null);
    assert.equal((await request(path, { method: 'PATCH', role: ROLES.ADMIN, body })).status, 403);
    assert.equal(mockReviewService.changeReviewStatus.mock.callCount(), 0);

    mockAdminService.getActiveAdmin.mock.mockImplementation(async () => ({
      u_id: userId,
      role: ADMIN_ROLES.MODERATOR,
    }));
    const badBody = { method: 'PATCH', role: ROLES.ADMIN, body: { status: 'DELETED' } };
    assert.equal((await request(path, badBody)).status, 400);

    mockReviewService.changeReviewStatus.mock.mockImplementationOnce(async () => body);
    const res = await request(path, { method: 'PATCH', role: ROLES.ADMIN, body });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.review.status, ReviewStatus.UNPUBLISHED);
  });
});
