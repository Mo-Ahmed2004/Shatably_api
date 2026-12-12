# Phase 0 — Foundations

| | |
|---|---|
| **Depends on** | — (current `main`: auth module only) |
| **Unlocks** | Every other phase |
| **Main plan** | [§3 Roles](../features_implementation_plan.md#3-roles--permission-model) · [§4 Schema](../features_implementation_plan.md#4-required-schema-changes-one-migration) · [§5 Building blocks](../features_implementation_plan.md#5-new-folders--shared-building-blocks) · [§10 Notifications](../features_implementation_plan.md#10-notifications) · [§11 Uploads](../features_implementation_plan.md#11-file-uploads) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) (mandatory) |

This phase adds **no new public endpoints**. It builds the shared pieces every module depends on: the migration, the seed, constants, shared validators, pagination, transactions, the transitions table, admin and `me` middlewares, notifications and uploads. Do it first and merge it on its own, so that later phases can start in parallel.

---

## 1. Scope

**In scope**

- One Prisma migration with every change from main plan §4 (additions **and** removed tables).
- `prisma/seed.js`: creates the first super admin.
- Shared utils: `constants.js`, `pagination.js`, `object.js`, `storage.js` (backed by **Neon Object Storage**, see §4.4).
- `config/storage.js`: the S3 client for Neon Object Storage (new dependencies `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`).
- `validations/common.js`, filled with the field rules moved out of `authValidator.js`.
- `repositories/transaction.js`, `policies/transitions.js`.
- `requireAdminRole`, `resolveMe` (in `authMiddleware.js`).
- `services/notifications.js` + `repositories/notifications.js` (internal only; the endpoints come in Phase 7).
- `uploadMiddleware.js` (new dependency `multer`) + a Multer normalizer in `errorHandlingMiddleware.js`.
- `services/accounts.js`: account helpers shared by auth, users (Phase 1) and admin (Phase 8).
- Shared OpenAPI components in `docs/yaml/common.yaml`.

**Out of scope:** any `/users`, `/providers`, `/posts`… router (Phase 1+).

---

## 2. Discovery & Reuse (do this first)

| Need | Already exists | Action |
|---|---|---|
| Email, password, text rules | Private `emailField`, `passwordField`, `requiredText`, `optionalText` in [authValidator.js](../../../src/validations/authValidator.js) | **Move** them to `common.js` and import them back into `authValidator.js`. |
| User / provider / worker / company field sets | `userFields`, `providerFields`, and the bodies of `workerProviderSchema` / `contractingCompanyProviderSchema` | **Move** the field objects to `common.js` so Phase 1 (`PATCH /users/me`, `PATCH /providers/me`) can reuse them with `.partial()`. |
| `pick` | Private in [services/auth.js](../../../src/services/auth.js) | **Move** it to `utils/object.js` (it will be used by auth, users and admin). |
| `resolveUserRole`, `formatProviderProfile`, `assertUserIsNew`, `buildUserData` | Private in `services/auth.js` | **Move** them to `services/accounts.js`. `auth.js` imports them. |
| Duplicate email/phone lookup | `authRepo.findUserByEmailOrPhone(email, phone_num)` | **Extend** it with an optional `excludeUserId` (Phase 1 profile edits need "taken by someone else"). |
| Revoke sessions | `authRepo.revokeAllUserTokens(user_id, client)` | Reuse as-is (Phase 1 status changes). |
| Role checks | `verifyAuth`, `allowedTo` | Keep. Add `requireAdminRole` and `resolveMe` next to them. |
| Error classes / normalizers | `AppError`, `NotFoundError`, `ValidationError`, `errorHandlingMiddleware.js` | Reuse. Add **one** normalizer for Multer. |
| `'client' / 'provider' / 'admin'` literals | Scattered in `services/auth.js` | Replace with `ROLES.*`. |

All existing auth tests must keep passing **unchanged** after the moves. That is the proof that nothing was duplicated or broken.

---

## 3. Schema & Migration

Edit [prisma/schema.prisma](../../../prisma/schema.prisma), then run `npm run prisma:migrate -- --name phase0_foundations --create-only`. **Hand-edit the SQL** as described below, then run `npm run prisma:migrate` to apply it.

### 3.1 Changes (main plan §4.1)

| # | Change |
|---|---|
| 1 | `Notification.recipient_id String @db.Uuid` (FK → `users.u_id`, `onDelete: Cascade`) + back-relation `User.notifications Notification[] @relation("UserNotifications")` |
| 2 | `enum NotificationType { NEW_APPLICATION APPLICATION_STATUS NEW_INVITATION INVITATION_STATUS MILESTONE_STATUS PAYMENT_STATUS DOC_STATUS NEW_REVIEW NEW_MESSAGE ACCOUNT_STATUS POST_STATUS }`, `Notification.type NotificationType`, `Notification.link String?` |
| 3 | `MilestoneStatus` gains `COMPLETED` |
| 4 | `enum AdminRole { SUPER_ADMIN MODERATOR }`; `Admin.role AdminRole @default(MODERATOR)` |
| 5 | `JobPostTrade.type trade_types` |
| 6 | `User.created_at DateTime @default(now())`, `Contract.created_at DateTime @default(now())` |
| 7 | Indexes: `@@index([recipient_id, status])` on notifications, `@@index([status, created_at])` on job_posts, `@@index([provider_id])` on job_applications, `@@index([chat_id, sent_at])` on messages |

### 3.2 Removals (main plan §4.2)

Delete the models `Team`, `TeamMember` and `InvitationApplication`, and their back-relations: `Provider.team`, `Worker.ledTeams`, `Worker.teamMembership`, `JobInvitation.invitationApplication` and `JobApplication.invitationApplication`.

### 3.3 Hand-edits to the generated SQL

Prisma's default SQL for some of these changes would drop data or fail. Fix it before applying:

```sql
-- (a) Admin.role String -> AdminRole: convert instead of drop + add
CREATE TYPE "AdminRole" AS ENUM ('SUPER_ADMIN', 'MODERATOR');
ALTER TABLE "admins"
  ALTER COLUMN "role" TYPE "AdminRole"
  USING (CASE WHEN UPPER(REPLACE("role", '-', '_')) = 'SUPER_ADMIN' THEN 'SUPER_ADMIN' ELSE 'MODERATOR' END)::"AdminRole",
  ALTER COLUMN "role" SET DEFAULT 'MODERATOR';

-- (b) JobPostTrade.type String -> trade_types (rows with unknown values must be fixed first)
ALTER TABLE "job_post_trades" ALTER COLUMN "type" TYPE "trade_types" USING UPPER("type")::"trade_types";

-- (c) recipient_id is NOT NULL and existing notifications have no owner.
--     No feature creates notifications yet, so clear them before adding the column.
DELETE FROM "notifications";
```

Review the rest of the generated SQL: `DROP TABLE "team_members"`, `"teams"` and `"invitation_applications"`, the new enum values and the indexes. Commit `prisma/migrations/<timestamp>_phase0_foundations/`.

### 3.4 Seed: `prisma/seed.js`

- Register it in [prisma7.config.ts](../../../prisma7.config.ts): `migrations: { path: 'prisma/migrations', seed: 'node --env-file-if-exists=.env prisma/seed.js' }`.
- New `.env.example` keys: `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_FNAME`, `SEED_ADMIN_LNAME`, `SEED_ADMIN_PHONE`, `SEED_ADMIN_CITY`, `PLATFORM_FEE_PERCENT=10`. The storage keys are listed in §4.4.
- Behaviour: **idempotent**. `prisma.user.upsert({ where: { email } , update: {}, create: { ...userData, admin: { create: { role: 'SUPER_ADMIN' } } } })`. Hash the password with `hashPassword` from `src/utils/password.js`. Reuse `src/config/DBconnection.js` and call `disconnectDB()` at the end. The script fails with a clear message if a `SEED_ADMIN_*` variable is missing, and never logs the password.

---

## 4. Shared Utils (`src/utils/`)

### 4.1 `constants.js`

```js
export const ROLES = Object.freeze({ CLIENT: 'client', PROVIDER: 'provider', ADMIN: 'admin' });
export const ADMIN_ROLES = Object.freeze({ SUPER_ADMIN: 'SUPER_ADMIN', MODERATOR: 'MODERATOR' });

// Actors used by policies/transitions.js (never hardcode these strings elsewhere)
export const ACTORS = Object.freeze({
  OWNER: 'owner', APPLICANT: 'applicant', INVITEE: 'invitee', CLIENT: 'client',
  PROVIDER: 'provider', PARTICIPANT: 'participant', ADMIN: 'admin', SYSTEM: 'system', NONE: 'none',
});

export const PLATFORM_FEE_PERCENT = Number(process.env.PLATFORM_FEE_PERCENT) || 10;
export const PAGINATION = Object.freeze({ DEFAULT_LIMIT: 20, MAX_LIMIT: 100 });
export const UPLOADS = Object.freeze({
  IMAGE_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
  DOC_TYPES: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
  IMAGE_MAX_MB: 5,
  DOC_MAX_MB: 10,
  MAX_POST_PHOTOS: 10,
  MAX_PORTFOLIO_IMAGES: 10,
  MAX_DOCS_PER_UPLOAD: 5,
});
export const RECOMMENDED_POSTS_LIMIT = 20;
export const STORAGE = Object.freeze({
  SIGNED_URL_TTL_SECONDS: Number(process.env.STORAGE_SIGNED_URL_TTL_SECONDS) || 300, // Neon max is 7 days
  FOLDERS: Object.freeze({
    POST_PHOTOS: 'post-photos',          // public bucket
    PORTFOLIO: 'portfolio',              // public bucket
    PROVIDER_DOCS: 'provider-docs',      // private bucket
    PAYMENT_PROOFS: 'payment-proofs',    // private bucket
  }),
});
```

### 4.2 `pagination.js`

```js
export const toPage = ({ page, limit }) => ({ skip: (page - 1) * limit, take: limit });
export const pageMeta = ({ page, limit }, total) => ({ page, limit, total, pages: Math.ceil(total / limit) });
```

### 4.3 `object.js`

`pick(obj, keys)`, moved unchanged from `services/auth.js`.

### 4.4 File storage: Neon Object Storage

All uploaded files (post photos, portfolio images, provider verification docs, payment proofs) are stored in **[Neon Object Storage](https://neon.com/docs/storage/overview)**, an S3-compatible store that lives inside the Neon project. Nothing is written to the server's disk, and nothing is served by Express.

#### Neon facts this design relies on

- Neon speaks a subset of the S3 API. It is used through the AWS SDK v3 with **path-style addressing** (`forcePathStyle: true`) and SigV4.
- Credentials are **branch-scoped**, and each Neon branch has its **own endpoint and its own buckets**. A test branch therefore gets isolated storage.
- A bucket is either `private` (default: every read needs a credential or a presigned URL) or `public_read` (anonymous reads, credentialed writes). **The access level cannot be changed after creation.**
- Public object URL: `${AWS_ENDPOINT_URL_S3}/<bucket>/<key>`. There is no CDN.
- Presigned GET/PUT URLs are supported, valid for up to 7 days.
- Neon may answer `503 SlowDown`. The SDK's default retry (3 attempts with backoff) handles it.

#### One-time setup (per Neon branch: dev, test, prod)

```sh
neon buckets create shatably-public --access-level public_read   # post photos, portfolio images
neon buckets create shatably-private                              # provider docs, payment proofs (private by default)
neon credentials create --scope storage:read --scope storage:write
neon env pull --file .env.neon   # writes the AWS_* variables; copy them into .env, then delete .env.neon
```

#### Environment variables

| Variable | Source | Example |
|---|---|---|
| `AWS_ACCESS_KEY_ID` | credential `token_id` | `nak_live_…` |
| `AWS_SECRET_ACCESS_KEY` | credential `s3_secret_access_key` (shown **once**) | `nsk_live_…` |
| `AWS_ENDPOINT_URL_S3` | branch storage endpoint | `https://br-xxxx.storage.c-2.us-east-2.aws.neon.tech` |
| `AWS_REGION` | project region | `us-east-2` |
| `STORAGE_PUBLIC_BUCKET` | our naming | `shatably-public` |
| `STORAGE_PRIVATE_BUCKET` | our naming | `shatably-private` |
| `STORAGE_SIGNED_URL_TTL_SECONDS` | our setting | `300` |

These are the standard AWS names, so any AWS SDK client in the app would pick them up. Shatably uses no other AWS service, so there is no conflict. Never commit real values: `.env` is git-ignored and `.env.example` holds placeholders. In CI, store them as GitHub Actions secrets.

#### `src/config/storage.js`: the S3 client (third-party integration lives in `config/`)

```js
import { S3Client } from '@aws-sdk/client-s3';
import logger from '../utils/logger.js';

const REQUIRED = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_ENDPOINT_URL_S3', 'AWS_REGION', 'STORAGE_PUBLIC_BUCKET', 'STORAGE_PRIVATE_BUCKET'];

export const s3Client = new S3Client({
  region: process.env.AWS_REGION,
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,                      // required by Neon
  requestChecksumCalculation: 'WHEN_REQUIRED', // Neon docs: recent SDKs embed checksums in presigned PUTs, which breaks uploads
});

export const BUCKETS = Object.freeze({
  public: process.env.STORAGE_PUBLIC_BUCKET,
  private: process.env.STORAGE_PRIVATE_BUCKET,
});

// Called from server.js at startup (like connectDB): fail fast with a clear message
export function assertStorageConfigured() {
  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length) {
    logger.error({ missing }, 'Neon Object Storage is not configured');
    process.exit(1);
  }
}
```

`assertStorageConfigured()` is called in `server.js` only (not `app.js`), so unit tests that import `app.js` don't need storage variables.

#### `src/utils/storage.js`: the only module that talks to the bucket

| Function | Behaviour |
|---|---|
| `saveFile(buffer, { folder, originalName, mimeType, visibility })` | `visibility ∈ 'public' \| 'private'` selects `BUCKETS[visibility]`. Key = `${folder}/${randomUUID()}${ext}` (the extension comes from `originalName`, lowercased; the user's file name is never used as the key). `PutObjectCommand({ Bucket, Key, Body: buffer, ContentType: mimeType })`. Returns `{ key }`. Logs `debug` `{ folder, visibility, key, size }`. |
| `deleteFile(key, visibility)` | `DeleteObjectCommand`. S3 delete is idempotent; other failures are logged at `warn` and **not** rethrown (a leftover object must never fail the user's request). |
| `deleteFiles(keys, visibility)` | Cleanup helper for rollbacks: `Promise.allSettled` of `deleteFile`. |
| `publicUrl(key)` | `${AWS_ENDPOINT_URL_S3}/${BUCKETS.public}/${key}`, computed at read time. |
| `signedReadUrl(key, { downloadName } = {})` | `getSignedUrl(s3Client, new GetObjectCommand({ Bucket: BUCKETS.private, Key: key, ...(downloadName && { ResponseContentDisposition: \`attachment; filename="${downloadName}"\` }) }), { expiresIn: STORAGE.SIGNED_URL_TTL_SECONDS })`. Only called **after** a policy check. |

**Rules**

- **Store the object key, never a full URL**, in DB columns (`job_post_photos.photo_url`, `portfolio_item_images.image_url`, `provider_verification_docs.file_url`, `payments.verification_img`). Every Neon branch has a different endpoint, so stored URLs would break on branch, reset or move. Services turn keys into URLs with `publicUrl` / `signedReadUrl` when building responses.
- **Public bucket** = content any logged-in user may see (post photos, portfolio images). **Private bucket** = provider docs and payment proofs. Never put a private file in the public bucket: its access level can't be changed later.
- **Private file endpoints** (`GET /providers/:providerId/docs/:docId/file`, `GET /payments/:paymentId/verification`) check the policy, then answer **`302` redirect** to a short-lived presigned URL (`STORAGE_SIGNED_URL_TTL_SECONDS`, default 300). Files never pass through Express, and `<img src>` / download links keep working with cookie auth.
- **Uploads stay server-side:** `multer.memoryStorage()` → validation (type, size, count) → `saveFile`. That keeps the MIME/size checks and the policy checks on the server. Presigned browser PUTs are a possible later optimisation, not part of this plan.
- **Rollback:** a service that saves files and then fails its DB write calls `deleteFiles(keys)` before rethrowing. When a row is deleted, the service deletes its objects **after** the transaction commits.

---

## 5. Validation (`src/validations/common.js`)

Moved from `authValidator.js` (same messages, so the existing `authValidator.test.js` keeps passing):

- `emailField`, `passwordField`, `phoneField` (the `phone_num` regex), `requiredText(label, max)`, `optionalText(label, max)`
- `tradesField`: the `trades` array rule (enum from `trade_types`, min 1, no duplicates)
- `hourlyRateField`: the `hourly_rate` preprocess + number rule
- `foundAtField`: the `found_at` preprocess + "not in the future" rule
- Field **objects**: `userProfileFields` (`fname, lname, email, phone_num, city, area, street, preferred_lang`), `providerProfileFields` (`description, trades`), `workerFields` (`hourly_rate, availability, experience`), `companyFields` (`name, rep_title, found_at`)

New shared shapes:

```js
export const uuidParams = (...names) =>
  z.object(Object.fromEntries(names.map((n) => [n, z.uuid(`${n} must be a valid id`)])));

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1, 'page must be at least 1').default(1),
  limit: z.coerce.number().int().min(1).max(PAGINATION.MAX_LIMIT, `limit must be at most ${PAGINATION.MAX_LIMIT}`).default(PAGINATION.DEFAULT_LIMIT),
});

export const statusBody = (prismaEnum) =>
  z.object({
    status: z.enum(Object.values(prismaEnum), { error: `status must be one of: ${Object.values(prismaEnum).join(', ')}` }),
    reason: optionalText('Reason', 500),
  });

export const positiveMoney = (label) => z.coerce.number({ error: `${label} must be a number` })
  .positive(`${label} must be greater than 0`).max(9999999999.99, `${label} is too large`);

export const dateField = (label) => z.coerce.date({ error: `${label} must be a valid date` });
export const sortField = (values) => z.enum(values, { error: `sort must be one of: ${values.join(', ')}` }).optional();
```

`authValidator.js` then becomes: `clientSignupSchema = z.object({ ...userProfileFields, password: passwordField })`, and provider schemas built from `providerProfileFields` + `workerFields` / `companyFields`. **Its exports stay identical.**

---

## 6. Repositories

### 6.1 `repositories/transaction.js`

```js
import prisma from '../config/DBconnection.js';
export const runInTransaction = (work) => prisma.$transaction(work);
```

### 6.2 `repositories/admins.js` (minimal now; Phase 8 adds more)

```js
// Find
export const findActiveAdminById = (u_id, db = prisma) =>
  db.admin.findFirst({ where: { u_id, user: { status: 'ACTIVE' } }, select: { u_id: true, role: true } });
```

### 6.3 `repositories/notifications.js` (create only; Phase 7 adds reads)

```js
// Create / Update
export const create = ({ recipient_id, type, message, link }, db = prisma) =>
  db.notification.create({ data: { recipient_id, type, message, link } });

// attachTo: keeps the ERD's 1:1 noti_id columns pointing to the latest notification
const ATTACHABLE = { jobApplication: 'app_id', jobInvitation: 'inv_id', milestone: 'm_id', payment: 'p_id' };
export const attach = ({ model, id }, notification_id, db = prisma) =>
  db[model].update({ where: { [ATTACHABLE[model]]: id }, data: { noti_id: notification_id } });
```

(`Message` is attached in Phase 7 because its primary key is composite.)

### 6.4 `repositories/auth.js` (extend, don't duplicate)

`findUserByEmailOrPhone(email, phone_num, excludeUserId = null)` adds `...(excludeUserId && { NOT: { u_id: excludeUserId } })`.

---

## 7. Policies: `policies/transitions.js`

Copy the table from main plan §5.7 exactly. Use `ACTORS.*` from constants for the actor names and `AppError` for the errors. Every entity's statuses come from Prisma enums. Export:

| Export | Contract |
|---|---|
| `TRANSITIONS` | Frozen object: `entity → from → to → actors[]`. Entities: `jobPost, application, invitation, contract, milestone, payment, review, providerDocs, user`. |
| `allowedNextStatuses(entity, from, actor)` | `string[]` of statuses this actor may move to. |
| `assertTransition(entity, from, to, actor)` | Throws `AppError('Already <TO>', 409)` if `from === to`, `AppError('Cannot change <entity> from <FROM> to <TO>', 409)` if the transition doesn't exist, and `AppError('You do not have permission to perform this action', 403)` if the actor isn't allowed. |

No DB, no `req`/`res`.

---

## 8. Services

### 8.1 `services/accounts.js` (moved from auth)

| Function | Notes |
|---|---|
| `resolveUserRole(user)` | Unchanged; returns `ROLES.*`. |
| `formatProviderProfile(provider, explicitType)` | Unchanged; also passes through `avg_rating` when present. |
| `assertUserIsNew({ email, phone_num }, { excludeUserId } = {})` | Same messages: `'An account with this email already exists'` / `'An account with this phone number already exists'` → 409. |
| `buildUserData(body)` | `pick(body, USER_FIELDS)` + hashed password. |

`services/auth.js` imports them and keeps its own exports and behaviour unchanged.

### 8.2 `services/admins.js` (minimal)

`getActiveAdmin(u_id)` → `adminRepo.findActiveAdminById(u_id)`. Logger: `logger.child({ layer: 'service', module: 'admins' })`.

### 8.3 `services/notifications.js`

```js
const notificationLogger = logger.child({ layer: 'service', module: 'notifications' });

// Called by other services INSIDE their transaction (pass tx as db)
export const notify = async ({ recipientId, type, message, link = null, attachTo = null }, db) => {
  const notification = await notificationRepo.create({ recipient_id: recipientId, type, message, link }, db);
  if (attachTo) await notificationRepo.attach(attachTo, notification.notification_id, db);
  notificationLogger.debug({ recipientId, type, notificationId: notification.notification_id }, 'Notification created');
  return notification;
};

export const notifyMany = (list, db) => Promise.all(list.map((n) => notify(n, db)));
```

`type` values come from the Prisma `NotificationType` enum (`import { NotificationType } from '@prisma/client'`), never string literals.

---

## 9. Middlewares

### 9.1 `authMiddleware.js` additions

- `requireAdminRole(...adminRoles)`: exactly as main plan §3.3. It uses `ROLES.ADMIN`, calls `adminService.getActiveAdmin`, sets `req.user.adminRole`, and returns 403 `'You do not have permission to perform this action'`. Log denials at `warn` with `{ userId, requiredRoles }`.
- `resolveMe(param)`: replaces `req.params[param] === 'me'` with `req.user.u_id`. It must run **after** `verifyAuth` and **before** `validate`.

### 9.2 `uploadMiddleware.js`

As in main plan §11, but the limits come from `UPLOADS` in constants. Multer uses **`memoryStorage()` only** (never `diskStorage`): it validates type, size and count, and leaves `req.file(s).buffer` for the service, which passes it to `saveFile` (Neon). The middleware never uploads by itself, because the upload must happen only after the service's policy checks pass. Export `uploadImage(field)`, `uploadImages(field, maxCount)` and `uploadDocs(field, maxCount)`. Unsupported type → `AppError('Unsupported file type. Allowed: <list>', 400)`.

### 9.3 `errorHandlingMiddleware.js`

Add `handleMulterError`: `err.name === 'MulterError'` → `LIMIT_FILE_SIZE` → `AppError('File is too large', 400)`, `LIMIT_FILE_COUNT` / `LIMIT_UNEXPECTED_FILE` → `AppError('Too many files or unexpected file field', 400)`. Append it to `normalizers`.

---

## 10. Controllers / Routes / `app.js`

There are no new controllers or routes, and `app.js` is unchanged: files are served by Neon (public URLs or presigned URLs), not by Express. `server.js` calls `assertStorageConfigured()` next to `connectDB()`.

---

## 11. Tests

### Unit (`tests/unit/`)

| File | Cases |
|---|---|
| `transitionsPolicy.test.js` | Table-driven: every `from → to` in `TRANSITIONS` succeeds for each listed actor and throws 403 for every other actor in `ACTORS`. A non-existent transition throws 409 with the descriptive message. `from === to` throws 409 `Already X`. `allowedNextStatuses` returns the exact lists. |
| `commonValidator.test.js` | `uuidParams` rejects non-UUIDs with `'<name> must be a valid id'`. `paginationQuery` defaults to `{ page: 1, limit: 20 }`, coerces strings and caps at 100. `statusBody(UserStatus)` accepts only enum values and trims `reason` (max 500). `positiveMoney` and `dateField` coerce strings. |
| `authValidator.test.js` | **Unchanged and still green** (proves the move). |
| `utils.test.js` | `toPage`, `pageMeta` (`pages` rounding, `total = 0`), `pick`. |
| `storage.test.js` | `mock.module('../../src/config/storage.js')` with a fake `s3Client.send`. `saveFile` picks the bucket from `visibility`, generates a UUID key under the folder (never the original file name) and sets `ContentType`. `deleteFile` swallows and logs errors. `publicUrl` = endpoint/bucket/key. `signedReadUrl` uses the private bucket and `STORAGE.SIGNED_URL_TTL_SECONDS` (mock `@aws-sdk/s3-request-presigner`). `assertStorageConfigured` exits when a variable is missing. |
| `adminMiddleware.test.js` | `requireAdminRole`: non-admin → 403; inactive or missing admin → 403; role mismatch → 403; match → `next()` with `req.user.adminRole` set. `resolveMe` replaces only the literal `me`. |
| `notificationsService.test.js` | `notify` creates with `recipient_id`, calls `attach` only when `attachTo` is given, passes `db` through. `notifyMany` creates N. |
| `uploadMiddleware.test.js` | Wrong MIME → 400 message; oversized file → 400 `'File is too large'` through the error handler. |
| `authService.test.js` / `authRoutes.test.js` | **Unchanged and still green.** Add `findUserByEmailOrPhone` exclude cases if you extend the mock. |

### Integration (`tests/integration/`)

`foundations.integration.test.js`:

- After `prisma:deploy`: `teams`, `team_members` and `invitation_applications` no longer exist. Assert it with a `findMany` on a related model, or simply by the absence of `prisma.team`; **no raw SQL**.
- `notify()` with the real DB creates a row with `recipient_id` and `type`, and `attachTo` updates `job_applications.noti_id`.
- `requireAdminRole` with a real `Admin { role: SUPER_ADMIN }` row passes, and with the user `SUSPENDED` it returns 403.
- Seed: running the seed twice leaves exactly one super admin with that email.

**Storage in integration tests.** CI runs PostgreSQL in a container, not on Neon, so integration tests must not need a real bucket. Add `tests/integration/helpers/fakeStorage.js`, which stubs `s3Client.send` with `mock.method(s3Client, 'send', …)` (the same technique as the `transporter.sendMail` stub) and an in-memory `Map` keyed by `Bucket/Key`. `PutObject` stores the object, `DeleteObject` removes it, and `GetObject` returns it. Tests assert objects exist or are deleted through that map. Presigned URLs are signed locally by the SDK (no `send` call), so the helper also sets dummy `AWS_*` / `STORAGE_*` variables (e.g. endpoint `https://storage.test.local`) before importing `app.js`; tests check the `Location` URL without following it. A separate opt-in smoke test (`storage.neon.integration.test.js`, skipped unless `STORAGE_E2E=1`) uploads, presigns, fetches and deletes one object against a **dedicated Neon test branch**, so the real Neon configuration (`forcePathStyle`, checksum setting) is verified without touching dev or prod buckets.

---

## 12. Swagger

There are no new paths. Create `docs/yaml/common.yaml` with reusable components (swagger-jsdoc merges files):

- `components.schemas.PageMeta` (`page, limit, total, pages`)
- `components.schemas.StatusChangeRequest` (`status`, `reason` ≤ 500)
- `components.parameters.Page`, `components.parameters.Limit`
- `components.responses.Unauthorized`, `Forbidden`, `NotFound` and `Conflict`, all `$ref`-ing the existing `ErrorResponse` in `auth.yaml`

Change `admin_role` in `auth.yaml` only if needed (it is already `enum: [SUPER_ADMIN, MODERATOR]`).

---

## 13. Verification & Definition of Done

```sh
npm install multer @aws-sdk/client-s3 @aws-sdk/s3-request-presigner
# one-time per Neon branch: create the two buckets + a storage credential (§4.4), then copy the values from `neon env pull --file .env.neon` into `.env`
npm run prisma:migrate          # applies phase0_foundations locally
npm run prisma:generate
npm run prisma:seed             # twice: still one super admin
npm run test:unit
npm run test:integration
```

- [ ] Migration applies cleanly on an empty DB **and** on a DB with existing auth data (admins keep their role, mapped to the enum).
- [ ] All existing auth unit + integration tests pass **without modification**.
- [ ] No `'client'`, `'provider'`, `'admin'` or `'SUPER_ADMIN'` literals remain in `src/` outside `constants.js`.
- [ ] `common.js` holds every shared field rule; `authValidator.js` no longer defines its own copies.
- [ ] `multer`, `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` added to `dependencies`; README dependency table updated.
- [ ] `shatably-public` (`public_read`) and `shatably-private` (`private`) buckets exist on the dev branch; the storage keys are in `.env` (real values) and `.env.example` (placeholders); CI has them as secrets for the opt-in Neon smoke test.
- [ ] No file is written to local disk and no static `/uploads` route exists; DB columns store object keys only.
- [ ] Self-review checklist of ImplementationRules §10.2 completed; PR opened with the CI-summary markers intact.
