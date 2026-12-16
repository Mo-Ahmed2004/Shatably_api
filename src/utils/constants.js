// ─── Global domain constants (one place; never scatter these literals) ──────────

// Account roles (signed into the JWT `role` claim)
export const ROLES = Object.freeze({ CLIENT: 'client', PROVIDER: 'provider', ADMIN: 'admin' });

// Admin sub-roles (mirror the Prisma `AdminRole` enum; loaded from the DB, never from the JWT)
export const ADMIN_ROLES = Object.freeze({ SUPER_ADMIN: 'SUPER_ADMIN', MODERATOR: 'MODERATOR' });

// Actors used by policies/transitions.js (never hardcode these strings elsewhere)
export const ACTORS = Object.freeze({
  OWNER: 'owner',
  APPLICANT: 'applicant',
  INVITEE: 'invitee',
  CLIENT: 'client',
  PROVIDER: 'provider',
  PARTICIPANT: 'participant',
  AUTHOR: 'author',
  SUBJECT: 'subject',
  PUBLIC: 'public',
  ADMIN: 'admin',
  SYSTEM: 'system',
  NONE: 'none',
});

// Business numbers
export const PLATFORM_FEE_PERCENT = Number(process.env.PLATFORM_FEE_PERCENT) || 10;
export const RECOMMENDED_POSTS_LIMIT = 20;
export const PORTFOLIO_PREVIEW_LIMIT = 3; // items embedded in GET /providers/:providerId

// Admin reports (GET /admin/reports/:type)
export const REPORT_TYPES = Object.freeze(['users', 'posts', 'contracts', 'payments']);
export const REPORT_FORMATS = Object.freeze({ JSON: 'json', CSV: 'csv' });
export const REPORT_MAX_ROWS = 5000;

// Pagination
export const PAGINATION = Object.freeze({
  DEFAULT_LIMIT: 20,
  CHAT_MESSAGES_LIMIT: 30,
  MAX_LIMIT: 100,
});

// Uploads (validated in uploadMiddleware.js before anything reaches storage)
export const UPLOADS = Object.freeze({
  IMAGE_TYPES: Object.freeze(['image/jpeg', 'image/png', 'image/webp']),
  DOC_TYPES: Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  IMAGE_MAX_MB: 5,
  DOC_MAX_MB: 10,
  MAX_POST_PHOTOS: 10,
  MAX_PORTFOLIO_IMAGES: 10,
  MAX_DOCS_PER_UPLOAD: 5,
});

// Neon Object Storage
export const STORAGE = Object.freeze({
  SIGNED_URL_TTL_SECONDS: Number(process.env.STORAGE_SIGNED_URL_TTL_SECONDS) || 300, // Neon max is 7 days
  VISIBILITY: Object.freeze({ PUBLIC: 'public', PRIVATE: 'private' }),
  FOLDERS: Object.freeze({
    POST_PHOTOS: 'post-photos', // public bucket
    PORTFOLIO: 'portfolio', // public bucket
    PROVIDER_DOCS: 'provider-docs', // private bucket
    PAYMENT_PROOFS: 'payment-proofs', // private bucket
  }),
});
