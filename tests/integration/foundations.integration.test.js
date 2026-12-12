import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationType, UserStatus, trade_types } from '@prisma/client';
import { ROLES, ADMIN_ROLES } from '../../src/utils/constants.js';
import { setupFakeStorage } from './helpers/fakeStorage.js';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

if (!process.env.DATABASE_URL_POOLED) {
  throw new Error(
    'DATABASE_URL_POOLED is not set. Configure .env.test (or CI env) pointing to a disposable test database before running integration tests.'
  );
}

const TEST_EMAIL_DOMAIN = '@phase0.test.shatably.local';

let prisma;
let connectDB;
let disconnectDB;
let runInTransaction;
let notify;
let requireAdminRole;
let seedSuperAdmin;
let hashPassword;
let fakeStorage;

before(async () => {
  fakeStorage = await setupFakeStorage();

  ({ default: prisma, connectDB, disconnectDB } = await import('../../src/config/DBconnection.js'));
  ({ runInTransaction } = await import('../../src/repositories/transaction.js'));
  ({ notify } = await import('../../src/services/notifications.js'));
  ({ requireAdminRole } = await import('../../src/middlewares/authMiddleware.js'));
  ({ seedSuperAdmin } = await import('../../prisma/seed.js'));
  ({ hashPassword } = await import('../../src/utils/password.js'));

  await connectDB();
});

beforeEach(async () => {
  fakeStorage.reset();
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_DOMAIN } },
  });
});

after(async () => {
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_DOMAIN } },
  });
  fakeStorage.restore();
  await disconnectDB();
});

describe('Phase 0 Foundations Integration (PostgreSQL)', () => {
  it('removes deprecated Team, TeamMember, and InvitationApplication models', async () => {
    assert.equal(prisma.team, undefined);
    assert.equal(prisma.teamMember, undefined);
    assert.equal(prisma.invitationApplication, undefined);

    // Related models remain queryable without the removed relations
    const providers = await prisma.provider.findMany({ take: 1 });
    assert.ok(Array.isArray(providers));
  });

  it('notify() creates a notification row with recipient_id + type and attachTo updates job_applications.noti_id', async () => {
    const password = await hashPassword('Password123!');

    const clientUser = await prisma.user.create({
      data: {
        fname: 'Client',
        lname: 'Phase0',
        email: `client${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201011110001',
        password,
        city: 'Cairo',
        client: { create: {} },
      },
    });

    const providerUser = await prisma.user.create({
      data: {
        fname: 'Provider',
        lname: 'Phase0',
        email: `provider${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201011110002',
        password,
        city: 'Cairo',
        provider: {
          create: {
            description: 'Plumbing expert',
            trades: { create: [{ trade: trade_types.PLUMBING }] },
            worker: { create: { hourly_rate: 150 } },
          },
        },
      },
    });

    const post = await prisma.jobPost.create({
      data: {
        posted_by: clientUser.u_id,
        title: 'Fix kitchen sink',
        property_type: 'Apartment',
        location: 'Cairo',
        trades: { create: [{ type: trade_types.PLUMBING, count: 1 }] },
      },
    });

    const app = await prisma.jobApplication.create({
      data: {
        post_id: post.post_id,
        provider_id: providerUser.u_id,
        bid: 500,
        start_date: new Date('2027-01-10'),
        duration: '2 days',
      },
    });

    const notification = await runInTransaction((tx) =>
      notify(
        {
          recipientId: clientUser.u_id,
          type: NotificationType.NEW_APPLICATION,
          message: 'You received a new application',
          link: `/posts/${post.post_id}`,
          attachTo: { model: 'jobApplication', id: app.app_id },
        },
        tx
      )
    );

    const savedNotification = await prisma.notification.findUnique({
      where: { notification_id: notification.notification_id },
    });
    assert.equal(savedNotification.recipient_id, clientUser.u_id);
    assert.equal(savedNotification.type, NotificationType.NEW_APPLICATION);
    assert.equal(savedNotification.link, `/posts/${post.post_id}`);

    const updatedApp = await prisma.jobApplication.findUnique({
      where: { app_id: app.app_id },
    });
    assert.equal(updatedApp.noti_id, notification.notification_id);
  });

  it('requireAdminRole passes for an ACTIVE SUPER_ADMIN and returns 403 when SUSPENDED', async () => {
    const password = await hashPassword('Password123!');
    const adminUser = await prisma.user.create({
      data: {
        fname: 'Admin',
        lname: 'Phase0',
        email: `admin${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201011110003',
        password,
        city: 'Cairo',
        admin: { create: { role: ADMIN_ROLES.SUPER_ADMIN } },
      },
    });

    // Active super admin -> passes and sets req.user.adminRole
    const reqActive = { user: { u_id: adminUser.u_id, role: ROLES.ADMIN } };
    let errActive = 'not-called';
    await requireAdminRole(ADMIN_ROLES.SUPER_ADMIN)(reqActive, {}, (e) => {
      errActive = e;
    });
    assert.equal(errActive, undefined);
    assert.equal(reqActive.user.adminRole, ADMIN_ROLES.SUPER_ADMIN);

    // Suspend the admin -> 403 immediately
    await prisma.user.update({
      where: { u_id: adminUser.u_id },
      data: { status: UserStatus.SUSPENDED },
    });

    const reqSuspended = { user: { u_id: adminUser.u_id, role: ROLES.ADMIN } };
    let errSuspended;
    await requireAdminRole(ADMIN_ROLES.SUPER_ADMIN)(reqSuspended, {}, (e) => {
      errSuspended = e;
    });
    assert.equal(errSuspended.statusCode, 403);
  });

  it('seedSuperAdmin is idempotent when run twice', async () => {
    const seedEnv = {
      SEED_ADMIN_EMAIL: `seeded-super${TEST_EMAIL_DOMAIN}`,
      SEED_ADMIN_PASSWORD: 'StrongPassword123!',
      SEED_ADMIN_FNAME: 'Seeded',
      SEED_ADMIN_LNAME: 'Admin',
      SEED_ADMIN_PHONE: '+201011110004',
      SEED_ADMIN_CITY: 'Cairo',
    };

    const first = await seedSuperAdmin(seedEnv, prisma);
    const second = await seedSuperAdmin(seedEnv, prisma);

    assert.equal(first.u_id, second.u_id);

    const matches = await prisma.user.findMany({
      where: { email: seedEnv.SEED_ADMIN_EMAIL },
      include: { admin: true },
    });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].admin?.role, ADMIN_ROLES.SUPER_ADMIN);
  });
});
