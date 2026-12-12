
import { S3Client } from '@aws-sdk/client-s3';
import logger from '../utils/logger.js';

const REQUIRED = [
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_ENDPOINT_URL_S3',
  'AWS_REGION',
  'STORAGE_PUBLIC_BUCKET',
  'STORAGE_PRIVATE_BUCKET',
];

export const s3Client = new S3Client({
  region: process.env.AWS_REGION,
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
});

export const BUCKETS = Object.freeze({
  public: process.env.STORAGE_PUBLIC_BUCKET,
  private: process.env.STORAGE_PRIVATE_BUCKET,
});

// Called from server.js at startup (like connectDB): fail fast with a clear message.
// Not called from app.js, so unit tests that import app.js don't need storage variables.
export function assertStorageConfigured() {
  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length) {
    logger.error({ missing }, 'Neon Object Storage is not configured');
    process.exit(1);
  }
}
