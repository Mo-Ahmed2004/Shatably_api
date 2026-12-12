
import prisma, { disconnectDB } from '../src/config/DBconnection.js';
import { hashPassword } from '../src/utils/password.js';
import { ADMIN_ROLES } from '../src/utils/constants.js';
import logger from '../src/utils/logger.js';

const seedLogger = logger.child({ layer: 'seed', module: 'admins' });

const REQUIRED = [
  'SEED_ADMIN_EMAIL',
  'SEED_ADMIN_PASSWORD',
  'SEED_ADMIN_FNAME',
  'SEED_ADMIN_LNAME',
  'SEED_ADMIN_PHONE',
  'SEED_ADMIN_CITY',
];

export const seedSuperAdmin = async (env = process.env, db = prisma) => {
  const missing = REQUIRED.filter((key) => !env[key]?.trim());
  if (missing.length) {
    throw new Error(`Cannot seed the super admin: missing environment variables ${missing.join(', ')}`);
  }

  const email = env.SEED_ADMIN_EMAIL.trim().toLowerCase();

  const user = await db.user.upsert({
    where: { email },
    update: {},
    create: {
      fname: env.SEED_ADMIN_FNAME.trim(),
      lname: env.SEED_ADMIN_LNAME.trim(),
      email,
      phone_num: env.SEED_ADMIN_PHONE.trim(),
      city: env.SEED_ADMIN_CITY.trim(),
      password: await hashPassword(env.SEED_ADMIN_PASSWORD),
      admin: { create: { role: ADMIN_ROLES.SUPER_ADMIN } },
    },
    select: { u_id: true, email: true },
  });

  // Never log the password
  seedLogger.info({ userId: user.u_id, email: user.email }, 'Super admin seeded');
  return user;
};

// Run only when executed directly (not when imported by tests)
const isDirectRun = process.argv[1]?.replace(/\\/g, '/').endsWith('prisma/seed.js');

if (isDirectRun) {
  try {
    await seedSuperAdmin();
  } catch (err) {
    seedLogger.error({ err: { message: err.message } }, 'Seeding failed');
    process.exitCode = 1;
  } finally {
    await disconnectDB();
  }
}
