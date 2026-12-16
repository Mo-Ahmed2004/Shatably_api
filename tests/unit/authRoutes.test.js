import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { signAccessToken } from '../../src/utils/token.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_DAYS = '7';
process.env.COOKIE_SAME_SITE = 'strict';
process.env.CLIENT_URL = 'http://localhost:5173';

const mockRepo = {
  publicUserSelect: {},
  findUserByEmail: mock.fn(),
  findUserById: mock.fn(),
  findUserProfileById: mock.fn(),
  findUserByEmailOrPhone: mock.fn(),
  createClient: mock.fn(),
  createProvider: mock.fn(),
  createRefreshToken: mock.fn(),
  findRefreshTokenByHash: mock.fn(),
  rotateRefreshToken: mock.fn(),
  revokeRefreshToken: mock.fn(),
  revokeAllUserTokens: mock.fn(),
  savePasswordResetToken: mock.fn(),
  findPasswordResetTokenByHash: mock.fn(),
  completePasswordReset: mock.fn(),
  changePasswordAndRevokeSessions: mock.fn(),
};

const mockEmail = {
  sendPasswordResetEmail: mock.fn(async () => {}),
};

let server;
let baseUrl;
let hashPassword;

before(async () => {
  mock.module('../../src/repositories/auth.js', { exports: mockRepo });
  mock.module('../../src/utils/email.js', { exports: mockEmail });

  const { default: app } = await import('../../src/app.js');
  ({ hashPassword } = await import('../../src/utils/password.js'));

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('Auth HTTP Routes (/api/v1/auth — mocked repository)', () => {
  beforeEach(() => {
    Object.values(mockRepo).forEach((fn) => fn.mock?.resetCalls());
    mockEmail.sendPasswordResetEmail.mock.resetCalls();
  });

  it('POST /signup/client returns 201, sets HttpOnly cookies, and omits password', async () => {
    mockRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => null);
    mockRepo.createClient.mock.mockImplementationOnce(async (userData) => ({
      u_id: 'u-client-1',
      fname: userData.fname,
      lname: userData.lname,
      email: userData.email,
      phone_num: userData.phone_num,
      city: userData.city,
      area: null,
      street: null,
      status: 'ACTIVE',
      preferred_lang: null,
    }));
    mockRepo.createRefreshToken.mock.mockImplementationOnce(async (row) => row);

    const res = await fetch(`${baseUrl}/api/v1/auth/signup/client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fname: 'Ahmed',
        lname: 'Ali',
        email: 'AHMED@example.com',
        phone_num: '+201012345678',
        password: 'Password123!',
        city: 'Cairo',
      }),
    });

    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.status, 'success');
    assert.equal(body.data.user.role, 'client');
    assert.equal(body.data.user.email, 'ahmed@example.com');
    assert.equal('password' in body.data.user, false);

    const setCookies = res.headers.getSetCookie();
    assert.ok(setCookies.some((c) => c.startsWith('accessToken=') && c.includes('HttpOnly')));
    assert.ok(setCookies.some((c) => c.startsWith('refreshToken=') && c.includes('HttpOnly')));
  });

  it('POST /signup/client returns 400 with field errors on invalid body', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/signup/client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bad', password: '123' }),
    });

    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.status, 'fail');
    assert.equal(body.message, 'Validation failed');
    assert.ok(Array.isArray(body.errors));
  });

  it('POST /signup/client returns 409 when email already exists', async () => {
    mockRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => ({
      email: 'ahmed@example.com',
      phone_num: '01000000000',
    }));

    const res = await fetch(`${baseUrl}/api/v1/auth/signup/client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fname: 'Ahmed',
        lname: 'Ali',
        email: 'ahmed@example.com',
        phone_num: '+201012345678',
        password: 'Password123!',
        city: 'Cairo',
      }),
    });

    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.status, 'fail');
  });

  it('POST /login sets cookies on valid credentials and returns 401 otherwise', async () => {
    const pwHash = await hashPassword('Password123!');
    mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => ({
      u_id: 'u-1',
      password: pwHash,
      status: 'ACTIVE',
      client: { u_id: 'u-1' },
    }));
    mockRepo.createRefreshToken.mock.mockImplementationOnce(async (row) => row);

    const okRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ahmed@example.com', password: 'Password123!' }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.getSetCookie().length, 2);

    mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => null);
    const badRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ahmed@example.com', password: 'Wrong' }),
    });
    assert.equal(badRes.status, 401);
  });

  it('POST /refresh rotates cookies and clears them on error', async () => {
    mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => ({
      id: 'tok-1',
      user_id: 'u-1',
      revoked_at: null,
      expires_at: new Date(Date.now() + 60_000),
      user: { u_id: 'u-1', status: 'ACTIVE', client: { u_id: 'u-1' } },
    }));
    mockRepo.rotateRefreshToken.mock.mockImplementationOnce(async () => true);

    const okRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: 'refreshToken=raw-refresh-token' },
    });
    assert.equal(okRes.status, 200);
    assert.ok(okRes.headers.getSetCookie().some((c) => c.startsWith('refreshToken=')));

    // Missing cookie -> 401 + cleared cookies (Expires=Thu, 01 Jan 1970)
    const errRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST' });
    assert.equal(errRes.status, 401);
    const cleared = errRes.headers.getSetCookie();
    assert.ok(cleared.some((c) => c.startsWith('accessToken=;') && c.includes('1970')));
    assert.ok(cleared.some((c) => c.startsWith('refreshToken=;') && c.includes('1970')));
  });

  it('POST /logout returns 204 and clears cookies', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/logout`, { method: 'POST' });
    assert.equal(res.status, 204);
    const cleared = res.headers.getSetCookie();
    assert.ok(cleared.some((c) => c.startsWith('accessToken=;')));
    assert.ok(cleared.some((c) => c.startsWith('refreshToken=;')));
  });

  it('GET /me requires auth and returns sanitized user profile or 403 for inactive user', async () => {
    const unauthRes = await fetch(`${baseUrl}/api/v1/auth/me`);
    assert.equal(unauthRes.status, 401);

    const accessToken = signAccessToken({ sub: 'u-client-1', role: 'client' });
    mockRepo.findUserProfileById.mock.mockImplementationOnce(async () => ({
      u_id: 'u-client-1',
      fname: 'Ahmed',
      lname: 'Ali',
      email: 'ahmed@example.com',
      phone_num: '01012345678',
      city: 'Cairo',
      area: null,
      street: null,
      status: 'ACTIVE',
      preferred_lang: 'en',
      admin: null,
      client: { u_id: 'u-client-1' },
      provider: null,
    }));

    const okRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: `accessToken=${accessToken}` },
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.status, 'success');
    assert.equal(okBody.data.user.u_id, 'u-client-1');
    assert.equal(okBody.data.user.role, 'client');
    assert.equal('password' in okBody.data.user, false);

    mockRepo.findUserProfileById.mock.mockImplementationOnce(async () => ({
      u_id: 'u-client-1',
      status: 'SUSPENDED',
      admin: null,
      client: { u_id: 'u-client-1' },
      provider: null,
    }));
    const inactiveRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: `accessToken=${accessToken}` },
    });
    assert.equal(inactiveRes.status, 403);
  });

  it('POST /signup/provider returns 201 for worker and 400 on invalid provider_type', async () => {
    mockRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => null);
    mockRepo.createProvider.mock.mockImplementationOnce(async (payload) => ({
      u_id: 'u-prov-1',
      ...payload.userData,
      password: undefined,
      area: null,
      street: null,
      status: 'ACTIVE',
      preferred_lang: null,
      provider: {
        description: payload.providerData.description,
        doc_status: 'PENDING',
        trades: payload.trades.map((trade) => ({ trade })),
        worker: { hourly_rate: '150', availability: 'Weekdays', experience: null },
        contractingCompany: null,
      },
    }));
    mockRepo.createRefreshToken.mock.mockImplementationOnce(async (row) => row);

    const okRes = await fetch(`${baseUrl}/api/v1/auth/signup/provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider_type: 'worker',
        fname: 'Mona',
        lname: 'Hassan',
        email: 'mona@example.com',
        phone_num: '+201198765432',
        password: 'Password123!',
        city: 'Giza',
        description: 'Residential electrician',
        trades: ['ELECTRICAL'],
        hourly_rate: 150,
        availability: 'Weekdays',
      }),
    });

    assert.equal(okRes.status, 201);
    const okBody = await okRes.json();
    assert.equal(okBody.data.user.role, 'provider');
    assert.equal(okBody.data.user.provider.provider_type, 'worker');

    const badRes = await fetch(`${baseUrl}/api/v1/auth/signup/provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider_type: 'unknown' }),
    });
    assert.equal(badRes.status, 400);
  });

  it('POST /request-password-reset & /reset-password return expected responses', async () => {
    mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => null);
    const reqRes = await fetch(`${baseUrl}/api/v1/auth/request-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ahmed@example.com' }),
    });
    assert.equal(reqRes.status, 200);

    mockRepo.findPasswordResetTokenByHash.mock.mockImplementationOnce(async () => null);
    const resetErr = await fetch(`${baseUrl}/api/v1/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'invalid', password: 'NewPassword123!' }),
    });
    assert.equal(resetErr.status, 400);

    mockRepo.findPasswordResetTokenByHash.mock.mockImplementationOnce(async () => ({
      id: 'rst-1',
      user_id: 'u-1',
      used_at: null,
      expires_at: new Date(Date.now() + 60_000),
      user: { u_id: 'u-1', status: 'ACTIVE' },
    }));
    mockRepo.completePasswordReset.mock.mockImplementationOnce(async () => true);
    const resetOk = await fetch(`${baseUrl}/api/v1/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'valid-token', password: 'NewPassword123!' }),
    });
    assert.equal(resetOk.status, 200);
    const resetOkBody = await resetOk.json();
    assert.equal(resetOkBody.status, 'success');
    const resetCleared = resetOk.headers.getSetCookie();
    assert.ok(resetCleared.some((cookie) => cookie.startsWith('accessToken=;')));
    assert.ok(resetCleared.some((cookie) => cookie.startsWith('refreshToken=;')));
  });

  it('POST /change-password requires auth, validates confirmation, and clears both cookies', async () => {
    const body = {
      oldPassword: 'CurrentPassword123!',
      newPassword: 'NewPassword123!',
      confirmPassword: 'NewPassword123!',
    };
    const unauthenticated = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(unauthenticated.status, 401);

    const accessToken = signAccessToken({ sub: 'u-1', role: 'client' });
    const invalidConfirmation = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `accessToken=${accessToken}`,
      },
      body: JSON.stringify({ ...body, confirmPassword: 'DifferentPassword123!' }),
    });
    assert.equal(invalidConfirmation.status, 400);
    assert.equal(mockRepo.findUserById.mock.callCount(), 0);

    mockRepo.findUserById.mock.mockImplementationOnce(async () => ({
      u_id: 'u-1',
      password: await hashPassword(body.oldPassword),
      status: 'ACTIVE',
    }));
    mockRepo.changePasswordAndRevokeSessions.mock.mockImplementationOnce(async () => true);
    const changed = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `accessToken=${accessToken}`,
      },
      body: JSON.stringify(body),
    });

    assert.equal(changed.status, 200);
    const result = await changed.json();
    assert.match(result.message, /please log in again/i);
    const clearedCookies = changed.headers.getSetCookie();
    assert.ok(clearedCookies.some((cookie) => cookie.startsWith('accessToken=;')));
    assert.ok(clearedCookies.some((cookie) => cookie.startsWith('refreshToken=;')));
  });

  it('returns 400 on malformed JSON and 404 on unknown routes', async () => {
    const badJson = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);

    const notFound = await fetch(`${baseUrl}/api/v1/does-not-exist`);
    assert.equal(notFound.status, 404);
  });
});
