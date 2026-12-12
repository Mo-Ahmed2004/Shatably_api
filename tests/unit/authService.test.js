import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
process.env.JWT_ACCESS_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_DAYS = '7';
process.env.RESET_TOKEN_EXPIRES_MINUTES = '20';
process.env.CLIENT_URL = 'http://localhost:5173/';

const mockRepo = {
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

let authService;
let hashPassword;
let verifyPassword;
let hashToken;

before(async () => {
  mock.module('../../src/repositories/auth.js', { exports: mockRepo });
  mock.module('../../src/utils/email.js', { exports: mockEmail });

  authService = await import('../../src/services/auth.js');
  ({ hashPassword, verifyPassword } = await import('../../src/utils/password.js'));
  ({ hashToken } = await import('../../src/utils/token.js'));
});

describe('authService (mocked repository & email)', () => {
  beforeEach(() => {
    Object.values(mockRepo).forEach((fn) => fn.mock.resetCalls());
    mockEmail.sendPasswordResetEmail.mock.resetCalls();
  });

  describe('signupClient & signupProvider', () => {
    it('throws 409 when email already exists', async () => {
      mockRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => ({
        email: 'ahmed@example.com',
        phone_num: '01000000000',
      }));

      await assert.rejects(
        () =>
          authService.signupClient(
            {
              fname: 'Ahmed',
              lname: 'Ali',
              email: 'ahmed@example.com',
              phone_num: '01099999999',
              password: 'Password123!',
              city: 'Cairo',
            },
            '127.0.0.1'
          ),
        (err) => err.statusCode === 409 && /email already exists/i.test(err.message)
      );
      assert.equal(mockRepo.createClient.mock.callCount(), 0);
    });

    it('throws 409 when phone number already exists', async () => {
      mockRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => ({
        email: 'other@example.com',
        phone_num: '01012345678',
      }));

      await assert.rejects(
        () =>
          authService.signupClient({
            fname: 'Ahmed',
            lname: 'Ali',
            email: 'ahmed@example.com',
            phone_num: '01012345678',
            password: 'Password123!',
            city: 'Cairo',
          }),
        (err) => err.statusCode === 409 && /phone number already exists/i.test(err.message)
      );
    });

    it('hashes password, creates client, and issues session tokens', async () => {
      mockRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => null);
      mockRepo.createClient.mock.mockImplementationOnce(async (data) => ({
        u_id: 'client-1',
        ...data,
        password: undefined,
        status: 'ACTIVE',
      }));
      mockRepo.createRefreshToken.mock.mockImplementationOnce(async (row) => row);

      const res = await authService.signupClient(
        {
          fname: 'Ahmed',
          lname: 'Ali',
          email: 'ahmed@example.com',
          phone_num: '01012345678',
          password: 'Password123!',
          city: 'Cairo',
        },
        '127.0.0.1'
      );

      assert.equal(res.user.role, 'client');
      assert.ok(res.accessToken);
      assert.ok(res.rawToken);

      const createdArg = mockRepo.createClient.mock.calls[0].arguments[0];
      assert.match(createdArg.password, /^\$argon2id\$/);
      assert.equal(mockRepo.createRefreshToken.mock.callCount(), 1);
      assert.equal(
        mockRepo.createRefreshToken.mock.calls[0].arguments[0].token_hash,
        hashToken(res.rawToken)
      );
    });

    it('formats worker provider response cleanly', async () => {
      mockRepo.findUserByEmailOrPhone.mock.mockImplementationOnce(async () => null);
      mockRepo.createProvider.mock.mockImplementationOnce(async () => ({
        u_id: 'prov-1',
        fname: 'Mona',
        lname: 'Hassan',
        email: 'mona@example.com',
        phone_num: '01198765432',
        city: 'Giza',
        area: null,
        street: null,
        status: 'ACTIVE',
        preferred_lang: null,
        provider: {
          description: 'Electrician',
          doc_status: 'PENDING',
          trades: [{ trade: 'ELECTRICAL' }, { trade: 'SMART_HOME' }],
          worker: { hourly_rate: '150', availability: 'Weekdays', experience: null },
          contractingCompany: null,
        },
      }));
      mockRepo.createRefreshToken.mock.mockImplementationOnce(async (row) => row);

      const res = await authService.signupProvider(
        {
          provider_type: 'worker',
          fname: 'Mona',
          lname: 'Hassan',
          email: 'mona@example.com',
          phone_num: '01198765432',
          password: 'Password123!',
          city: 'Giza',
          description: 'Electrician',
          trades: ['ELECTRICAL', 'SMART_HOME'],
          hourly_rate: 150,
          availability: 'Weekdays',
        },
        '127.0.0.1'
      );

      assert.equal(res.user.role, 'provider');
      assert.equal(res.user.provider.provider_type, 'worker');
      assert.deepEqual(res.user.provider.trades, ['ELECTRICAL', 'SMART_HOME']);
      assert.equal(res.user.provider.hourly_rate, '150');
    });
  });

  describe('login', () => {
    it('rejects unknown email and wrong password with 401', async () => {
      mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () => authService.login({ email: 'missing@example.com', password: 'Password123!' }),
        (err) => err.statusCode === 401
      );

      const pwHash = await hashPassword('CorrectPass123!');
      mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => ({
        u_id: 'u-1',
        password: pwHash,
        status: 'ACTIVE',
        client: { u_id: 'u-1' },
      }));
      await assert.rejects(
        () => authService.login({ email: 'u@example.com', password: 'WrongPass!' }),
        (err) => err.statusCode === 401
      );
    });

    it('rejects inactive users and roleless users with 403', async () => {
      const pwHash = await hashPassword('Password123!');

      mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => ({
        u_id: 'u-banned',
        password: pwHash,
        status: 'BANNED',
        client: { u_id: 'u-banned' },
      }));
      await assert.rejects(
        () => authService.login({ email: 'banned@example.com', password: 'Password123!' }),
        (err) => err.statusCode === 403 && /not active/i.test(err.message)
      );

      mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => ({
        u_id: 'u-norole',
        password: pwHash,
        status: 'ACTIVE',
      }));
      await assert.rejects(
        () => authService.login({ email: 'norole@example.com', password: 'Password123!' }),
        (err) => err.statusCode === 403 && /no assigned role/i.test(err.message)
      );
    });

    it('issues session on valid credentials', async () => {
      const pwHash = await hashPassword('Password123!');
      mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => ({
        u_id: 'u-1',
        password: pwHash,
        status: 'ACTIVE',
        client: { u_id: 'u-1' },
      }));
      mockRepo.createRefreshToken.mock.mockImplementationOnce(async (row) => row);

      const session = await authService.login(
        { email: 'u@example.com', password: 'Password123!' },
        '127.0.0.1'
      );

      assert.equal(session.role, 'client');
      assert.ok(session.accessToken);
      assert.ok(session.rawToken);
    });
  });

  describe('refreshSession & logout', () => {
    it('rejects missing, unknown, and expired refresh tokens with 401', async () => {
      await assert.rejects(
        () => authService.refreshSession(undefined),
        (err) => err.statusCode === 401 && /missing/i.test(err.message)
      );

      mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () => authService.refreshSession('unknown-token'),
        (err) => err.statusCode === 401 && /invalid/i.test(err.message)
      );

      mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 't-1',
        user_id: 'u-1',
        revoked_at: null,
        expires_at: new Date(Date.now() - 10_000),
        user: { u_id: 'u-1', status: 'ACTIVE', client: { u_id: 'u-1' } },
      }));
      await assert.rejects(
        () => authService.refreshSession('expired-token'),
        (err) => err.statusCode === 401 && /expired/i.test(err.message)
      );
    });

    it('detects refresh token reuse and revokes all sessions for that user', async () => {
      mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 't-1',
        user_id: 'u-1',
        revoked_at: new Date('2026-01-01T00:00:00Z'),
        expires_at: new Date(Date.now() + 60_000),
        user: { u_id: 'u-1', status: 'ACTIVE', client: { u_id: 'u-1' } },
      }));
      mockRepo.revokeAllUserTokens.mock.mockImplementationOnce(async () => ({ count: 2 }));

      await assert.rejects(
        () => authService.refreshSession('replayed-token', '127.0.0.1'),
        (err) => err.statusCode === 401 && /reuse detected/i.test(err.message)
      );
      assert.equal(mockRepo.revokeAllUserTokens.mock.callCount(), 1);
      assert.deepEqual(mockRepo.revokeAllUserTokens.mock.calls[0].arguments, ['u-1']);
    });

    it('rotates valid refresh token and issues new tokens', async () => {
      mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 't-1',
        user_id: 'u-1',
        revoked_at: null,
        expires_at: new Date(Date.now() + 60_000),
        user: { u_id: 'u-1', status: 'ACTIVE', provider: { u_id: 'u-1' } },
      }));
      mockRepo.rotateRefreshToken.mock.mockImplementationOnce(async () => true);

      const result = await authService.refreshSession('valid-raw-token', '127.0.0.1');
      assert.ok(result.accessToken);
      assert.ok(result.rawToken);
      assert.notEqual(result.rawToken, 'valid-raw-token');
      assert.equal(mockRepo.rotateRefreshToken.mock.callCount(), 1);
    });

    it('revokes tokens and throws 403/401 on inactive user, roleless user, or concurrent rotation', async () => {
      mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 't-1',
        user_id: 'u-1',
        revoked_at: null,
        expires_at: new Date(Date.now() + 60_000),
        user: { u_id: 'u-1', status: 'BANNED', client: { u_id: 'u-1' } },
      }));
      await assert.rejects(
        () => authService.refreshSession('tok'),
        (err) => err.statusCode === 403
      );
      assert.equal(mockRepo.revokeAllUserTokens.mock.callCount(), 1);

      mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 't-2',
        user_id: 'u-2',
        revoked_at: null,
        expires_at: new Date(Date.now() + 60_000),
        user: { u_id: 'u-2', status: 'ACTIVE' },
      }));
      await assert.rejects(
        () => authService.refreshSession('tok'),
        (err) => err.statusCode === 403 && /no assigned role/i.test(err.message)
      );

      mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 't-3',
        user_id: 'u-3',
        revoked_at: null,
        expires_at: new Date(Date.now() + 60_000),
        user: { u_id: 'u-3', status: 'ACTIVE', client: { u_id: 'u-3' } },
      }));
      mockRepo.rotateRefreshToken.mock.mockImplementationOnce(async () => false);
      await assert.rejects(
        () => authService.refreshSession('tok', '127.0.0.1'),
        (err) => err.statusCode === 401 && /reuse detected/i.test(err.message)
      );
      assert.equal(mockRepo.revokeAllUserTokens.mock.callCount(), 2);
    });

    it('logout revokes active token and ignores missing or already revoked tokens', async () => {
      await authService.logout(undefined);
      assert.equal(mockRepo.findRefreshTokenByHash.mock.callCount(), 0);

      mockRepo.findRefreshTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 't-2',
        user_id: 'u-1',
        revoked_at: null,
      }));
      mockRepo.revokeRefreshToken.mock.mockImplementationOnce(async () => ({}));
      await authService.logout('active-token');
      assert.equal(mockRepo.revokeRefreshToken.mock.callCount(), 1);
    });
  });

  describe('getMe', () => {
    it('returns formatted profile for client, provider, and admin users', async () => {
      mockRepo.findUserProfileById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-client',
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
        client: { u_id: 'u-client' },
        provider: null,
      }));

      const clientProfile = await authService.getMe('u-client');
      assert.equal(clientProfile.role, 'client');
      assert.equal('client' in clientProfile, false);
      assert.equal('provider' in clientProfile, false);

      mockRepo.findUserProfileById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-prov',
        fname: 'Mona',
        lname: 'Hassan',
        email: 'mona@example.com',
        phone_num: '01198765432',
        city: 'Giza',
        area: null,
        street: null,
        status: 'ACTIVE',
        preferred_lang: null,
        created_at: new Date('2026-12-01T10:00:00Z'),
        admin: null,
        client: null,
        provider: {
          description: 'Electrician',
          doc_status: 'APPROVED',
          avg_rating: '4.75',
          trades: [{ trade: 'ELECTRICAL' }],
          worker: { hourly_rate: '150', availability: 'Weekdays', experience: '10y' },
          contractingCompany: null,
        },
      }));

      const providerProfile = await authService.getMe('u-prov');
      assert.equal(providerProfile.role, 'provider');
      assert.ok(providerProfile.created_at instanceof Date);
      assert.equal(providerProfile.provider.provider_type, 'worker');
      assert.equal(providerProfile.provider.avg_rating, '4.75');
      assert.deepEqual(providerProfile.provider.trades, ['ELECTRICAL']);
      assert.equal(providerProfile.provider.hourly_rate, '150');

      mockRepo.findUserProfileById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-admin',
        fname: 'Sara',
        lname: 'Admin',
        email: 'sara@example.com',
        phone_num: '01234567890',
        city: 'Cairo',
        area: null,
        street: null,
        status: 'ACTIVE',
        preferred_lang: 'en',
        admin: { role: 'super_admin' },
        client: null,
        provider: null,
      }));

      const adminProfile = await authService.getMe('u-admin');
      assert.equal(adminProfile.role, 'admin');
      assert.equal(adminProfile.admin_role, 'super_admin');
    });

    it('throws 404 for missing user and 403 for inactive or roleless users', async () => {
      mockRepo.findUserProfileById.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () => authService.getMe('missing-id'),
        (err) => err.statusCode === 404 && /not found/i.test(err.message)
      );

      mockRepo.findUserProfileById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-banned',
        status: 'BANNED',
        client: { u_id: 'u-banned' },
      }));
      await assert.rejects(
        () => authService.getMe('u-banned'),
        (err) => err.statusCode === 403 && /not active/i.test(err.message)
      );

      mockRepo.findUserProfileById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-norole',
        status: 'ACTIVE',
        admin: null,
        client: null,
        provider: null,
      }));
      await assert.rejects(
        () => authService.getMe('u-norole'),
        (err) => err.statusCode === 403 && /no assigned role/i.test(err.message)
      );
    });
  });

  describe('password reset', () => {
    it('does nothing for unknown or inactive emails in requestPasswordReset', async () => {
      mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => null);
      await authService.requestPasswordReset('nobody@example.com');

      mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => ({
        u_id: 'u-1',
        status: 'SUSPENDED',
      }));
      await authService.requestPasswordReset('suspended@example.com');

      assert.equal(mockRepo.savePasswordResetToken.mock.callCount(), 0);
      assert.equal(mockEmail.sendPasswordResetEmail.mock.callCount(), 0);
    });

    it('saves hashed token and emails link with configured RESET_TOKEN_EXPIRES_MINUTES', async () => {
      mockRepo.findUserByEmail.mock.mockImplementationOnce(async () => ({
        u_id: 'u-1',
        fname: 'Ahmed',
        email: 'ahmed@example.com',
        status: 'ACTIVE',
      }));
      mockRepo.savePasswordResetToken.mock.mockImplementationOnce(async () => ({}));

      await authService.requestPasswordReset('ahmed@example.com');

      assert.equal(mockRepo.savePasswordResetToken.mock.callCount(), 1);
      assert.equal(mockEmail.sendPasswordResetEmail.mock.callCount(), 1);

      const emailArgs = mockEmail.sendPasswordResetEmail.mock.calls[0].arguments[0];
      assert.equal(emailArgs.to, 'ahmed@example.com');
      assert.equal(emailArgs.expiresInMinutes, 20);
      assert.match(emailArgs.resetUrl, /^http:\/\/localhost:5173\/reset-password\?token=/);
    });

    it('rejects invalid/used/expired reset tokens and completes valid password reset', async () => {
      mockRepo.findPasswordResetTokenByHash.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () => authService.resetPassword({ token: 'bad', password: 'NewPassword123!' }),
        (err) => err.statusCode === 400
      );

      mockRepo.findPasswordResetTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 'r-1',
        user_id: 'u-1',
        used_at: null,
        expires_at: new Date(Date.now() + 60_000),
        user: { u_id: 'u-1', status: 'ACTIVE' },
      }));
      mockRepo.completePasswordReset.mock.mockImplementationOnce(async () => true);

      await authService.resetPassword({ token: 'good-token', password: 'NewPassword123!' });
      assert.equal(mockRepo.completePasswordReset.mock.callCount(), 1);
      const resetArg = mockRepo.completePasswordReset.mock.calls[0].arguments[0];
      assert.match(resetArg.passwordHash, /^\$argon2id\$/);

      mockRepo.findPasswordResetTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 'r-inactive',
        user_id: 'u-2',
        used_at: null,
        expires_at: new Date(Date.now() + 60_000),
        user: { u_id: 'u-2', status: 'BANNED' },
      }));
      await assert.rejects(
        () => authService.resetPassword({ token: 'banned-user-token', password: 'NewPassword123!' }),
        (err) => err.statusCode === 403 && /not active/i.test(err.message)
      );

      mockRepo.findPasswordResetTokenByHash.mock.mockImplementationOnce(async () => ({
        id: 'r-2',
        user_id: 'u-1',
        used_at: null,
        expires_at: new Date(Date.now() + 60_000),
        user: { u_id: 'u-1', status: 'ACTIVE' },
      }));
      mockRepo.completePasswordReset.mock.mockImplementationOnce(async () => false);
      await assert.rejects(
        () => authService.resetPassword({ token: 'raced-token', password: 'NewPassword123!' }),
        (err) => err.statusCode === 400
      );
    });
  });

  describe('changePassword', () => {
    it('verifies the current password, updates its hash, and revokes sessions', async () => {
      const currentPasswordHash = await hashPassword('CurrentPassword123!');
      mockRepo.findUserById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-1',
        password: currentPasswordHash,
        status: 'ACTIVE',
      }));
      mockRepo.changePasswordAndRevokeSessions.mock.mockImplementationOnce(async () => true);

      await authService.changePassword('u-1', {
        oldPassword: 'CurrentPassword123!',
        newPassword: 'NewPassword123!',
      });

      assert.equal(mockRepo.changePasswordAndRevokeSessions.mock.callCount(), 1);
      const changeArgs =
        mockRepo.changePasswordAndRevokeSessions.mock.calls[0].arguments[0];
      assert.equal(changeArgs.user_id, 'u-1');
      assert.equal(changeArgs.currentPasswordHash, currentPasswordHash);
      assert.equal(await verifyPassword(changeArgs.passwordHash, 'NewPassword123!'), true);
    });

    it('rejects incorrect passwords and inactive or missing users', async () => {
      const currentPasswordHash = await hashPassword('CurrentPassword123!');
      mockRepo.findUserById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-1',
        password: currentPasswordHash,
        status: 'ACTIVE',
      }));
      await assert.rejects(
        () =>
          authService.changePassword('u-1', {
            oldPassword: 'WrongPassword123!',
            newPassword: 'NewPassword123!',
          }),
        (err) => err.statusCode === 401 && /current password is incorrect/i.test(err.message)
      );
      assert.equal(mockRepo.changePasswordAndRevokeSessions.mock.callCount(), 0);

      mockRepo.findUserById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-2',
        password: currentPasswordHash,
        status: 'SUSPENDED',
      }));
      await assert.rejects(
        () =>
          authService.changePassword('u-2', {
            oldPassword: 'CurrentPassword123!',
            newPassword: 'NewPassword123!',
          }),
        (err) => err.statusCode === 403
      );

      mockRepo.findUserById.mock.mockImplementationOnce(async () => null);
      await assert.rejects(
        () =>
          authService.changePassword('missing', {
            oldPassword: 'CurrentPassword123!',
            newPassword: 'NewPassword123!',
          }),
        (err) => err.statusCode === 404
      );
    });

    it('rejects if the password changes concurrently after verification', async () => {
      const currentPasswordHash = await hashPassword('CurrentPassword123!');
      mockRepo.findUserById.mock.mockImplementationOnce(async () => ({
        u_id: 'u-1',
        password: currentPasswordHash,
        status: 'ACTIVE',
      }));
      mockRepo.changePasswordAndRevokeSessions.mock.mockImplementationOnce(async () => false);

      await assert.rejects(
        () =>
          authService.changePassword('u-1', {
            oldPassword: 'CurrentPassword123!',
            newPassword: 'NewPassword123!',
          }),
        (err) => err.statusCode === 401
      );
    });
  });
});
