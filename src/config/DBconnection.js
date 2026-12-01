import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import logger from '../utils/logger.js';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL_POOLED, //takes the pooled string ->for concurrent requests
});

const adapter = new PrismaPg(pool);

const prisma = new PrismaClient({
  adapter,
  log:
    process.env.NODE_ENV === 'development'
      ? ['query', 'warn', 'error']
      : ['warn', 'error'],
});

export async function connectDB() {
  try {
    await prisma.$connect();
    logger.info('Connected to PostgreSQL via Prisma');
  } catch (error) {
    logger.error({ err: error }, 'Failed to connect to PostgreSQL');
    process.exit(1);
  }
}

export async function disconnectDB() {
  await prisma.$disconnect();
  await pool.end();
  logger.info('Disconnected from PostgreSQL');
}

export default prisma;