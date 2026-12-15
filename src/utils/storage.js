// ─── File storage (Neon Object Storage) ─────────────────────────────────────────
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { s3Client, BUCKETS } from '../config/storage.js';
import { STORAGE } from './constants.js';
import logger from './logger.js';

const storageLogger = logger.child({ layer: 'util', module: 'storage' });

const bucketFor = (visibility) => {
  const bucket = BUCKETS[visibility];
  if (!bucket) throw new Error(`Unknown storage visibility: ${visibility}`);
  return bucket;
};

// Upload
// Key = <folder>/<uuid><ext>. The user's file name is never used as the key (only its extension).
export const saveFile = async (buffer, { folder, originalName = '', mimeType, visibility }) => {
  const Bucket = bucketFor(visibility);
  const ext = path.extname(originalName).toLowerCase();
  const key = `${folder}/${randomUUID()}${ext}`;

  await s3Client.send(new PutObjectCommand({ Bucket, Key: key, Body: buffer, ContentType: mimeType }));

  storageLogger.debug({ folder, visibility, key, size: buffer?.length }, 'File stored');
  return { key };
};

// Saves multer files one by one and returns their keys; if one fails, removes what was already stored
export const saveFiles = async (files, { folder, visibility }) => {
  const keys = [];
  try {
    for (const file of files) {
      const { key } = await saveFile(file.buffer, {
        folder,
        originalName: file.originalname,
        mimeType: file.mimetype,
        visibility,
      });
      keys.push(key);
    }
    return keys;
  } catch (err) {
    await deleteFiles(keys, visibility);
    throw err;
  }
};

// Delete
// S3 delete is idempotent. Failures are logged, never rethrown: a leftover object must never fail the user's request.
export const deleteFile = async (key, visibility) => {
  if (!key) return;
  try {
    await s3Client.send(new DeleteObjectCommand({ Bucket: bucketFor(visibility), Key: key }));
    storageLogger.debug({ key, visibility }, 'File deleted');
  } catch (err) {
    storageLogger.warn({ key, visibility, err: { name: err.name, message: err.message } }, 'File delete failed');
  }
};

// Cleanup helper for rollbacks (a service saved files, then its DB write failed)
export const deleteFiles = (keys = [], visibility) =>
  Promise.allSettled(keys.map((key) => deleteFile(key, visibility)));

// Read URLs
// Public bucket: anonymous URL, computed at read time (every Neon branch has its own endpoint).
export const publicUrl = (key) => {
  const endpoint = (process.env.AWS_ENDPOINT_URL_S3 || '').replace(/\/+$/, '');
  return `${endpoint}/${BUCKETS.public}/${key}`;
};

// Private bucket: short-lived presigned GET. Only call AFTER a policy check.
export const signedReadUrl = (key, { downloadName } = {}) => {
  const safeName = downloadName?.replace(/["\r\n]/g, '');
  return getSignedUrl(
    s3Client,
    new GetObjectCommand({
      Bucket: BUCKETS.private,
      Key: key,
      ...(safeName && { ResponseContentDisposition: `attachment; filename="${safeName}"` }),
    }),
    { expiresIn: STORAGE.SIGNED_URL_TTL_SECONDS }
  );
};
