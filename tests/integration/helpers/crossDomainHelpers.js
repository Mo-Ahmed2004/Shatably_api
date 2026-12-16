// Shared harness for cross-domain user-story integration tests.
// Enforces a strict fail-fast guard so tests can NEVER touch a production/remote DB,
// stubs S3 via setupFakeStorage() and SMTP via transporter.sendMail, and cleans up
// only records belonging to the calling file's unique email domain.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mock } from 'node:test';
import { setupFakeStorage } from './fakeStorage.js';

const ALLOWED_TEST_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', 'postgres']);

export const DEFAULT_PASSWORD = 'Password123!';
export const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
export const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n% cross-domain test document\n%%EOF\n');

const assertUrlIsSafeTestDb = (rawUrl, varName) => {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${varName} is not a valid database URL.`);
  }

  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();

  if (!ALLOWED_TEST_HOSTS.has(host)) {
    throw new Error(
      `SAFETY ABORT: ${varName} points to non-local host "${host}". Cross-domain tests only run against a local/disposable test PostgreSQL instance.`
    );
  }
  if (!dbName.includes('test')) {
    throw new Error(
      `SAFETY ABORT: ${varName} targets database "${dbName}" which does not contain "test". Refusing to run.`
    );
  }
};

export const assertSafeTestDatabase = () => {
  if (process.env.STORAGE_E2E) {
    throw new Error('SAFETY ABORT: STORAGE_E2E must not be set for cross-domain integration tests.');
  }
  if (!process.env.DATABASE_URL_POOLED) {
    throw new Error(
      'DATABASE_URL_POOLED is not set. Configure .env.test (or disposable local test env) before running cross-domain integration tests.'
    );
  }
  assertUrlIsSafeTestDb(process.env.DATABASE_URL_POOLED, 'DATABASE_URL_POOLED');
  if (process.env.DATABASE_URL_UNPOOLED) {
    assertUrlIsSafeTestDb(process.env.DATABASE_URL_UNPOOLED, 'DATABASE_URL_UNPOOLED');
  }
};

export const toCookieHeader = (res) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

export const inDays = (days) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

export const startCrossDomainEnv = async (emailDomain) => {
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';
  process.env.JWT_ACCESS_SECRET ||= 'integration-test-jwt-secret-minimum-32-chars';
  process.env.JWT_ACCESS_EXPIRES_IN ||= '15m';
  process.env.REFRESH_TOKEN_EXPIRES_DAYS ||= '7';
  process.env.RESET_TOKEN_EXPIRES_MINUTES ||= '15';
  process.env.PLATFORM_FEE_PERCENT ||= '10';

  assertSafeTestDatabase();

  const fakeStorage = await setupFakeStorage();

  const [
    { default: app },
    { default: prisma, connectDB, disconnectDB },
    { hashPassword },
    { transporter },
  ] = await Promise.all([
    import('../../../src/app.js'),
    import('../../../src/config/DBconnection.js'),
    import('../../../src/utils/password.js'),
    import('../../../src/utils/email.js'),
  ]);

  const sendMailMock = mock.method(transporter, 'sendMail', async () => ({
    messageId: 'cross-domain-stub-message-id',
  }));

  const cleanup = async () => {
    const testUser = { email: { endsWith: emailDomain } };
    const belongsToTestUser = {
      OR: [
        { application: { provider: { user: testUser } } },
        { application: { jobPost: { client: { user: testUser } } } },
      ],
    };

    const linkedPortfolios = await prisma.contractPortfolio.findMany({
      where: { contract: belongsToTestUser },
      select: { pid: true },
    });
    const portfolioIds = linkedPortfolios.map((row) => row.pid);

    await prisma.payment.deleteMany({
      where: { milestone: belongsToTestUser },
    });
    if (portfolioIds.length > 0) {
      await prisma.portfolioItem.deleteMany({ where: { pid: { in: portfolioIds } } });
    }
    await prisma.contract.deleteMany({ where: belongsToTestUser });
    await prisma.user.deleteMany({ where: testUser });
  };

  await connectDB();
  await cleanup();

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const api = (path, cookies = '', { method = 'GET', json, formData, redirect = 'manual' } = {}) =>
    fetch(`${baseUrl}/api/v1${path}`, {
      method,
      redirect,
      headers: {
        ...(cookies ? { Cookie: cookies } : {}),
        ...(json !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: formData ?? (json !== undefined ? JSON.stringify(json) : undefined),
    });

  const expectData = async (res, status = 200) => {
    const text = await res.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    assert.equal(res.status, status, `Expected HTTP ${status}, got ${res.status}: ${text}`);
    return body?.data;
  };

  const loginAs = async (email, password = DEFAULT_PASSWORD) => {
    const res = await api('/auth/login', '', {
      method: 'POST',
      json: { email, password },
    });
    assert.equal(res.status, 200, `Login failed for ${email}`);
    return toCookieHeader(res);
  };

  const seedUser = async (key, phone, roleData, extra = {}) =>
    prisma.user.create({
      data: {
        fname: extra.fname ?? key,
        lname: extra.lname ?? 'CrossDomain',
        email: `${key}${emailDomain}`,
        phone_num: phone,
        password: await hashPassword(extra.password ?? DEFAULT_PASSWORD),
        city: extra.city ?? 'Cairo',
        ...roleData,
      },
    });

  const stop = async () => {
    await cleanup();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDB();
    sendMailMock.mock.restore();
    fakeStorage.restore();
  };

  return {
    app,
    prisma,
    baseUrl,
    fakeStorage,
    sendMailMock,
    cleanup,
    stop,
    api,
    expectData,
    loginAs,
    seedUser,
    toCookieHeader,
    inDays,
  };
};
