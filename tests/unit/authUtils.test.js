import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.LOG_LEVEL = 'silent';

const { hashPassword, verifyPassword } = await import('../../src/utils/password.js');
const {
  signAccessToken,
  verifyAccessToken,
  hashToken,
  generateRefreshToken,
  setAccessCookie,
  setRefreshCookie,
  clearAccessCookie,
  clearRefreshCookie,
} = await import('../../src/utils/token.js');
const { transporter, sendPasswordResetEmail } = await import('../../src/utils/email.js');

const makeMockRes = () => {
  const cookies = [];
  const cleared = [];
  return {
    cookies,
    cleared,
    cookie(name, value, options) {
      cookies.push({ name, value, options });
    },
    clearCookie(name, options) {
      cleared.push({ name, options });
    },
  };
};

describe('auth security utils', () => {
  beforeEach(() => {
    process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
    process.env.JWT_ACCESS_EXPIRES_IN = '15m';
    process.env.REFRESH_TOKEN_EXPIRES_DAYS = '7';
    process.env.COOKIE_SAME_SITE = 'strict';
    process.env.NODE_ENV = 'test';
  });

  describe('password.js (argon2id)', () => {
    it('hashes and verifies matching passwords while rejecting mismatches', async () => {
      const hash = await hashPassword('MySecretPass123!');
      assert.match(hash, /^\$argon2id\$/);
      assert.equal(await verifyPassword(hash, 'MySecretPass123!'), true);
      assert.equal(await verifyPassword(hash, 'WrongPassword!'), false);
    });
  });

  describe('token.js', () => {
    it('signs and verifies access tokens and rejects tampered tokens', () => {
      const token = signAccessToken({ sub: 'user-123', role: 'client' });
      const decoded = verifyAccessToken(token);

      assert.equal(decoded.sub, 'user-123');
      assert.equal(decoded.role, 'client');
      assert.ok(Number.isFinite(decoded.exp));

      assert.throws(() => verifyAccessToken(`${token}tampered`));
    });

    it('hashes tokens deterministically with SHA-256 and generates refresh tokens', () => {
      assert.equal(hashToken('abc'), hashToken('abc'));
      assert.notEqual(hashToken('abc'), hashToken('abcd'));
      assert.match(hashToken('abc'), /^[a-f0-9]{64}$/);

      const { rawToken, tokenHash, expiresAt } = generateRefreshToken();
      assert.match(rawToken, /^[a-f0-9]{128}$/);
      assert.equal(tokenHash, hashToken(rawToken));
      assert.ok(expiresAt instanceof Date);
      assert.ok(expiresAt.getTime() > Date.now() + 6 * 24 * 60 * 60 * 1000);
    });

    it('sets and clears HttpOnly cookies respecting NODE_ENV and COOKIE_SAME_SITE', () => {
      process.env.NODE_ENV = 'production';
      process.env.COOKIE_SAME_SITE = 'lax';

      const res = makeMockRes();
      const accessToken = signAccessToken({ sub: 'user-123', role: 'provider' });
      const expiresAt = new Date(Date.now() + 3600_000);

      setAccessCookie(res, accessToken);
      setRefreshCookie(res, 'raw-refresh', expiresAt);
      clearAccessCookie(res);
      clearRefreshCookie(res);

      assert.equal(res.cookies[0].name, 'accessToken');
      assert.equal(res.cookies[0].options.httpOnly, true);
      assert.equal(res.cookies[0].options.secure, true);
      assert.equal(res.cookies[0].options.sameSite, 'lax');
      assert.equal(res.cookies[0].options.path, '/api/v1');
      assert.ok(res.cookies[0].options.maxAge > 0);

      assert.equal(res.cookies[1].name, 'refreshToken');
      assert.equal(res.cookies[1].options.path, '/api/v1/auth');
      assert.equal(res.cookies[1].options.expires, expiresAt);

      assert.deepEqual(
        res.cleared.map((c) => c.name),
        ['accessToken', 'refreshToken']
      );
      assert.equal(res.cleared[0].options.path, '/api/v1');
      assert.equal(res.cleared[0].options.sameSite, 'lax');
      assert.equal(res.cleared[1].options.path, '/api/v1/auth');
      assert.equal(res.cleared[1].options.sameSite, 'lax');
    });

    it('throws in setAccessCookie if decoded token lacks exp', () => {
      const res = makeMockRes();
      assert.throws(() => setAccessCookie(res, 'not-a-jwt'), /expiration/i);
    });
  });

  describe('email.js', () => {
    let sendMailMock;

    beforeEach(() => {
      process.env.MAIL_FROM = 'Shatably <no-reply@shatably.com>';
      process.env.SMTP_USER = 'smtp-user';
      process.env.RESET_TOKEN_EXPIRES_MINUTES = '15';
      sendMailMock = mock.method(transporter, 'sendMail', async () => ({ messageId: 'ok' }));
    });

    afterEach(() => {
      sendMailMock.mock.restore();
    });

    it('sends reset email with configured sender and expiry minutes', async () => {
      await sendPasswordResetEmail({
        to: 'ahmed@example.com',
        name: 'Ahmed',
        resetUrl: 'http://localhost:5173/reset-password?token=abc',
        expiresInMinutes: 25,
      });

      assert.equal(sendMailMock.mock.callCount(), 1);
      const mail = sendMailMock.mock.calls[0].arguments[0];
      assert.equal(mail.from, 'Shatably <no-reply@shatably.com>');
      assert.equal(mail.to, 'ahmed@example.com');
      assert.match(mail.text, /valid for 25 minutes/);
      assert.match(mail.html, /valid for 25 minutes/);
    });

    it('throws 500 when sender is missing or transport fails', async () => {
      delete process.env.MAIL_FROM;
      delete process.env.SMTP_USER;
      await assert.rejects(
        () =>
          sendPasswordResetEmail({
            to: 'a@b.com',
            name: 'A',
            resetUrl: 'http://localhost:5173/reset-password?token=abc',
          }),
        (err) => err.statusCode === 500 && /not configured/i.test(err.message)
      );

      process.env.MAIL_FROM = 'no-reply@shatably.com';
      sendMailMock.mock.mockImplementationOnce(async () => {
        throw new Error('SMTP connection failed');
      });
      await assert.rejects(
        () =>
          sendPasswordResetEmail({
            to: 'a@b.com',
            name: 'A',
            resetUrl: 'http://localhost:5173/reset-password?token=abc',
          }),
        (err) => err.statusCode === 500 && /failed to send/i.test(err.message)
      );
    });
  });
});
