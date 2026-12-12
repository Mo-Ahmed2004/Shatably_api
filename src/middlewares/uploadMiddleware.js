import multer from 'multer';
import { AppError } from '../utils/customError.js';
import { UPLOADS } from '../utils/constants.js';

const MB = 1024 * 1024;

const make = (types, maxMb) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxMb * MB },
    fileFilter: (req, file, cb) =>
      types.includes(file.mimetype)
        ? cb(null, true)
        : cb(new AppError(`Unsupported file type. Allowed: ${types.join(', ')}`, 400)),
  });

export const uploadImage = (field) => make(UPLOADS.IMAGE_TYPES, UPLOADS.IMAGE_MAX_MB).single(field);

export const uploadImages = (field, maxCount = UPLOADS.MAX_POST_PHOTOS) =>
  make(UPLOADS.IMAGE_TYPES, UPLOADS.IMAGE_MAX_MB).array(field, maxCount);

export const uploadDocs = (field, maxCount = UPLOADS.MAX_DOCS_PER_UPLOAD) =>
  make(UPLOADS.DOC_TYPES, UPLOADS.DOC_MAX_MB).array(field, maxCount);
