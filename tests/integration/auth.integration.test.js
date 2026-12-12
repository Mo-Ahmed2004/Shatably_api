import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET ||= 'integration-test-jwt-secret-minimum-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN ||= '15m';
process.env.REFRESH_TOKEN_EXPIRES_DAYS ||= '7';
process.env.RESET_TOKEN_EXPIRES_MINUTES ||= '15';
process.env.CLIENT_URL ||= 'http://localhost:5173';
process.env.MAIL_FROM ||= 'Shatably <no-reply@shatably.com>';

if (!process.env.DATABASE_URL_POOLED) {
  throw new Error(
    'DATABASE_URL_POOLED is not set. Configure .env.test (or CI env) pointing to a disposable test database before running integration tests.'
  );
}

const TEST_EMAIL_DOMAIN = '@test.shatably.local';

let app;
let prisma;
let connectDB;
let disconnectDB;
let transporter;
let server;
let baseUrl;
let sendMailMock;

before(async () => {
  ({ default: app } = await import('../../src/app.js'));
  ({ default: prisma, connectDB, disconnectDB } = await import('../../src/config/DBconnection.js'));
  ({ transporter } = await import('../../src/utils/email.js'));

  // Prevent integration tests from sending real SMTP emails
  sendMailMock = mock.method(transporter, 'sendMail', async () => ({ messageId: 'test-msg-id' }));

  await connectDB();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(async () => {
  sendMailMock.mock.resetCalls();
  // Scope cleanup strictly to test emails so non-test data is never touched
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_DOMAIN } },
  });
});

after(async () => {
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_DOMAIN } },
  });
  sendMailMock.mock.restore();
  await new Promise((resolve) => server.close(resolve));
  await disconnectDB();
});

const toCookieHeader = (res) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

describe('Auth Integration (/api/v1/auth + PostgreSQL)', () => {
  it('completes client signup, duplicate rejection, login, refresh rotation, reuse detection, and logout', async () => {
    const payload = {
      fname: 'Ahmed',
      lname: 'Integration',
      email: `ahmed${TEST_EMAIL_DOMAIN}`,
      phone_num: '+201099988877',
      password: 'Password123!',
      city: 'Cairo',
    };

    const signupRes = await fetch(`${baseUrl}/api/v1/auth/signup/client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(signupRes.status, 201);
    const signupJson = await signupRes.json();
    assert.equal(signupJson.data.user.role, 'client');

    // Duplicate email -> 409
    const dupRes = await fetch(`${baseUrl}/api/v1/auth/signup/client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, phone_num: '+201099988878' }),
    });
    assert.equal(dupRes.status, 409);

    // Login -> 200 + fresh cookies
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: payload.email, password: payload.password }),
    });
    assert.equal(loginRes.status, 200);
    const firstCookies = toCookieHeader(loginRes);

    // Hydrate current user via GET /me -> 200 (and 401 without cookies)
    const unauthMeRes = await fetch(`${baseUrl}/api/v1/auth/me`);
    assert.equal(unauthMeRes.status, 401);

    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: firstCookies },
    });
    assert.equal(meRes.status, 200);
    const meJson = await meRes.json();
    assert.equal(meJson.data.user.email, payload.email);
    assert.equal(meJson.data.user.role, 'client');
    assert.equal('password' in meJson.data.user, false);

    // Rotate refresh token -> 200 + new cookies
    const refreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: firstCookies },
    });
    assert.equal(refreshRes.status, 200);
    const rotatedCookies = toCookieHeader(refreshRes);

    // Replay old refresh token -> 401 reuse detected (revokes all sessions)
    const replayRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: firstCookies },
    });
    assert.equal(replayRes.status, 401);

    // Rotated token is now revoked as well
    const afterReplayRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: rotatedCookies },
    });
    assert.equal(afterReplayRes.status, 401);

    // Logout -> 204
    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Cookie: rotatedCookies },
    });
    assert.equal(logoutRes.status, 204);
  });

  it('registers a worker provider and completes password reset end-to-end', async () => {
    const email = `mona${TEST_EMAIL_DOMAIN}`;
    const signupRes = await fetch(`${baseUrl}/api/v1/auth/signup/provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider_type: 'worker',
        fname: 'Mona',
        lname: 'Hassan',
        email,
        phone_num: '+201188877766',
        password: 'OldPassword123!',
        city: 'Giza',
        description: 'Certified electrician',
        trades: ['ELECTRICAL', 'SMART_HOME'],
        hourly_rate: 150,
      }),
    });
    assert.equal(signupRes.status, 201);
    const signupJson = await signupRes.json();
    assert.equal(signupJson.data.user.provider.provider_type, 'worker');
    assert.equal(signupJson.data.user.provider.doc_status, 'PENDING');

    // Request password reset -> captures reset link from stubbed transporter.sendMail
    const reqResetRes = await fetch(`${baseUrl}/api/v1/auth/request-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(reqResetRes.status, 200);
    assert.equal(sendMailMock.mock.callCount(), 1);

    const mailText = sendMailMock.mock.calls[0].arguments[0].text;
    const match = mailText.match(/token=([a-f0-9]+)/i);
    assert.ok(match, 'Reset email should contain a hex token query param');
    const rawResetToken = match[1];

    // Complete password reset
    const resetRes = await fetch(`${baseUrl}/api/v1/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: rawResetToken, password: 'NewPassword123!' }),
    });
    assert.equal(resetRes.status, 200);

    // Reusing reset token fails -> 400
    const reuseResetRes = await fetch(`${baseUrl}/api/v1/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: rawResetToken, password: 'AnotherPassword123!' }),
    });
    assert.equal(reuseResetRes.status, 400);

    // Old password fails, new password succeeds
    const oldLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'OldPassword123!' }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'NewPassword123!' }),
    });
    assert.equal(newLogin.status, 200);
  });

  it('changes the authenticated password, revokes refresh sessions, and requires login again', async () => {
    const email = `password-change${TEST_EMAIL_DOMAIN}`;
    const oldPassword = 'OldPassword123!';
    const signupRes = await fetch(`${baseUrl}/api/v1/auth/signup/client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fname: 'Password',
        lname: 'Change',
        email,
        phone_num: '+201099988879',
        password: oldPassword,
        city: 'Cairo',
      }),
    });
    assert.equal(signupRes.status, 201);
    const previousCookies = toCookieHeader(signupRes);

    const changeRes = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: previousCookies,
      },
      body: JSON.stringify({
        oldPassword,
        newPassword: 'NewPassword123!',
        confirmPassword: 'NewPassword123!',
      }),
    });
    assert.equal(changeRes.status, 200);
    assert.match((await changeRes.json()).message, /please log in again/i);
    const clearedCookies = changeRes.headers.getSetCookie();
    assert.ok(clearedCookies.some((cookie) => cookie.startsWith('accessToken=;')));
    assert.ok(clearedCookies.some((cookie) => cookie.startsWith('refreshToken=;')));

    const revokedRefreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: previousCookies },
    });
    assert.equal(revokedRefreshRes.status, 401);

    const oldPasswordLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: oldPassword }),
    });
    assert.equal(oldPasswordLogin.status, 401);

    const newPasswordLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'NewPassword123!' }),
    });
    assert.equal(newPasswordLogin.status, 200);
  });
});
