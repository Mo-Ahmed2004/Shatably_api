# Phase 0 — Foundations (Implemented)

> **Source plan:** [docs/implementations/phases/phase-0-foundations.md](../implementations/phases/phase-0-foundations.md)  
> **Public endpoints added:** None (shared infrastructure only; `/api/v1/auth/*` remains unchanged).

## Status & Verification Snapshot

- **Unit & Swagger tests:** `npm run test:unit` — **143/143 passed** (58 existing auth/Swagger tests + 85 new Phase 0 unit tests).
- **Swagger static build:** `npm run docs:build` — passed (9 documented auth paths + shared components).
- **Pending environment-dependent checks (run once `.env` buckets, `SEED_ADMIN_*`, and `.env.test` DB are ready):**
  - `npm run prisma:migrate` / `npm run prisma:deploy`
  - `npm run prisma:seed` (twice to confirm idempotency)
  - `npm run test:integration` (and optional `STORAGE_E2E=1` against a dedicated Neon test branch)

---

## Added & Modified Files

### 1. Schema, Migration, Seed & Environment

| File | Action | Purpose & Exports / Changes |
|---|---|---|
| [prisma/schema.prisma](../../prisma/schema.prisma) | Modified | Added `NotificationType` and `AdminRole` enums; added `MilestoneStatus.COMPLETED`; added `Notification.recipient_id`, `type`, `link`, and `User.notifications`; converted `Admin.role` to `AdminRole` (`@default(MODERATOR)`) and `JobPostTrade.type` to `trade_types`; added `created_at` to `User` and `Contract`; added composite/lookup indexes on `notifications(recipient_id, status)`, `job_posts(status, created_at)`, `job_applications(provider_id)`, `messages(chat_id, sent_at)`; removed `Team`, `TeamMember`, and `InvitationApplication` models and their back-relations. |
| [prisma/migrations/20261212180000_phase0_foundations/migration.sql](../../prisma/migrations/20261212180000_phase0_foundations/migration.sql) | Added | Hand-edited migration SQL: converts `admins.role` and `job_post_trades.type` in place without data loss, clears empty `notifications` before adding `NOT NULL recipient_id`, adds new enums/columns/indexes/FK, and drops `teams`, `team_members`, and `invitation_applications`. |
| [prisma/seed.js](../../prisma/seed.js) | Added | Exports `seedSuperAdmin(env, db)` (idempotent `prisma.user.upsert` creating the initial `SUPER_ADMIN` from `SEED_ADMIN_*` env vars, hashing the password via `hashPassword` without logging it). Executes automatically when run directly via CLI. |
| [prisma7.config.ts](../../prisma7.config.ts) | Modified | Registered `migrations.seed: "node --env-file-if-exists=.env prisma/seed.js"`. |
| [.env.example](../../.env.example) | Modified | Added placeholder keys for `PLATFORM_FEE_PERCENT`, `SEED_ADMIN_*`, `AWS_*`, `STORAGE_PUBLIC_BUCKET`, `STORAGE_PRIVATE_BUCKET`, and `STORAGE_SIGNED_URL_TTL_SECONDS`. |

### 2. Config & Server Startup

| File | Action | Purpose & Exports |
|---|---|---|
| [src/config/storage.js](../../src/config/storage.js) | Added | Configures Neon Object Storage (S3-compatible) with `forcePathStyle: true` and `requestChecksumCalculation: 'WHEN_REQUIRED'`. Exports `s3Client`, `BUCKETS` (`public`, `private`), and `assertStorageConfigured()` (exits with code 1 if required storage env vars are missing). |
| [src/server.js](../../src/server.js) | Modified | Calls `assertStorageConfigured()` at startup before `connectDB()` (kept out of `src/app.js` so unit tests do not require storage env vars). |

### 3. Shared Utilities (`src/utils/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/utils/constants.js](../../src/utils/constants.js) | Added | Centralized frozen constants: `ROLES`, `ADMIN_ROLES`, `ACTORS`, `PLATFORM_FEE_PERCENT`, `RECOMMENDED_POSTS_LIMIT`, `PAGINATION`, `UPLOADS`, and `STORAGE` (`SIGNED_URL_TTL_SECONDS`, `VISIBILITY`, `FOLDERS`). |
| [src/utils/pagination.js](../../src/utils/pagination.js) | Added | `toPage({ page, limit })` (returns Prisma `{ skip, take }`) and `pageMeta({ page, limit }, total)` (returns `{ page, limit, total, pages }`). |
| [src/utils/object.js](../../src/utils/object.js) | Added | `pick(obj, keys)` moved from `services/auth.js` for reuse across modules. |
| [src/utils/storage.js](../../src/utils/storage.js) | Added | Only module that talks to Neon Object Storage buckets: `saveFile(buffer, { folder, originalName, mimeType, visibility })` (returns `{ key }`), `deleteFile(key, visibility)` (swallows/logs errors), `deleteFiles(keys, visibility)` (`Promise.allSettled` rollback helper), `publicUrl(key)`, and `signedReadUrl(key, { downloadName })`. |

### 4. Validations (`src/validations/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/validations/common.js](../../src/validations/common.js) | Added | Shared Zod field primitives (`emailField`, `passwordField`, `phoneField`, `requiredText`, `optionalText`, `tradesField`, `hourlyRateField`, `foundAtField`), reusable field objects (`userProfileFields`, `providerProfileFields`, `workerFields`, `companyFields`), and shared request shapes (`uuidParams`, `paginationQuery`, `sortField`, `statusBody`, `positiveMoney`, `dateField`). |
| [src/validations/authValidator.js](../../src/validations/authValidator.js) | Modified | Refactored to import shared rules and field objects from `common.js`; public exports (`loginSchema`, `requestPasswordResetSchema`, `resetPasswordSchema`, `changePasswordSchema`, `clientSignupSchema`, `providerSignupSchema`) remain identical. |

### 5. Repositories (`src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/repositories/transaction.js](../../src/repositories/transaction.js) | Added | Exports `runInTransaction(work)` wrapping `prisma.$transaction(work)` so services remain DB-agnostic. |
| [src/repositories/admins.js](../../src/repositories/admins.js) | Added | Exports `findActiveAdminById(u_id, db)` returning `{ u_id, role }` only when the admin's user account is `ACTIVE`. |
| [src/repositories/notifications.js](../../src/repositories/notifications.js) | Added | Exports `create({ recipient_id, type, message, link }, db)` and `attach({ model, id }, notification_id, db)` (updates `noti_id` on `jobApplication`, `jobInvitation`, `milestone`, or `payment`). |
| [src/repositories/auth.js](../../src/repositories/auth.js) | Modified | Extended `findUserByEmailOrPhone(email, phone_num, excludeUserId = null)` to optionally exclude a user's own `u_id` for profile updates. |

### 6. Policies (`src/policies/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/transitions.js](../../src/policies/transitions.js) | Added | Pure state-machine table `TRANSITIONS` (covering `jobPost`, `application`, `invitation`, `contract`, `milestone`, `payment`, `review`, `providerDocs`, `user`), `allowedNextStatuses(entity, from, actor)`, and `assertTransition(entity, from, to, actor)` (409 on no-op or invalid transition, 403 on disallowed actor). |

### 7. Services (`src/services/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/accounts.js](../../src/services/accounts.js) | Added | Shared account helpers extracted from `auth.js`: `USER_FIELDS`, `resolveUserRole(user)`, `formatProviderProfile(provider, explicitType)`, `assertUserIsNew({ email, phone_num }, { excludeUserId })`, and `buildUserData(body)`. |
| [src/services/admins.js](../../src/services/admins.js) | Added | Exports `getActiveAdmin(u_id)` delegating to `adminRepo.findActiveAdminById`. |
| [src/services/notifications.js](../../src/services/notifications.js) | Added | Internal notification service exporting `notify({ recipientId, type, message, link, attachTo }, db)` and `notifyMany(list, db)` for use inside service transactions. |
| [src/services/auth.js](../../src/services/auth.js) | Modified | Imports `pick` and account helpers from `utils/object.js` and `services/accounts.js`; replaced role string literals with `ROLES.*`. |

### 8. Middlewares (`src/middlewares/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/middlewares/authMiddleware.js](../../src/middlewares/authMiddleware.js) | Modified | Added `requireAdminRole(...adminRoles)` (loads active admin role from DB on every admin request, sets `req.user.adminRole`, logs denials at `warn`) and `resolveMe(param)` (rewrites `req.params[param] === 'me'` to `req.user.u_id`). |
| [src/middlewares/uploadMiddleware.js](../../src/middlewares/uploadMiddleware.js) | Added | Multer `memoryStorage()` upload middlewares using `UPLOADS` limits: `uploadImage(field)`, `uploadImages(field, maxCount)`, and `uploadDocs(field, maxCount)` (rejects unsupported MIME types with 400). |
| [src/middlewares/errorHandlingMiddleware.js](../../src/middlewares/errorHandlingMiddleware.js) | Modified | Added `handleMulterError` normalizer (`LIMIT_FILE_SIZE` → 400 `'File is too large'`, `LIMIT_FILE_COUNT` / `LIMIT_UNEXPECTED_FILE` → 400 `'Too many files or unexpected file field'`). |

### 9. OpenAPI / Swagger, Dependencies & Docs

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/common.yaml](../../docs/yaml/common.yaml) | Added | Reusable OpenAPI components: `PageMeta`, `StatusChangeRequest`, `Page` & `Limit` parameters, and `Unauthorized`, `Forbidden`, `NotFound`, `Conflict` responses. |
| [package.json](../../package.json) / [package-lock.json](../../package-lock.json) | Modified | Added `multer`, `@aws-sdk/client-s3`, and `@aws-sdk/s3-request-presigner`. |
| [README.md](../../README.md) | Modified | Documented the three new runtime dependencies in the dependency table. |

### 10. Tests

| File | Scope | What it verifies |
|---|---|---|
| [tests/unit/transitionsPolicy.test.js](../../tests/unit/transitionsPolicy.test.js) | Unit | All 9 entities, frozen structure, every `(from → to, actor)` combination, 409 errors, `allowedNextStatuses`. |
| [tests/unit/commonValidator.test.js](../../tests/unit/commonValidator.test.js) | Unit | `uuidParams`, `paginationQuery`, `statusBody`, `positiveMoney`, `dateField`, `sortField`, `userProfileFields.partial()`. |
| [tests/unit/utils.test.js](../../tests/unit/utils.test.js) | Unit | `toPage`, `pageMeta`, `pick`. |
| [tests/unit/storage.test.js](../../tests/unit/storage.test.js) | Unit | `saveFile`, `deleteFile`, `deleteFiles`, `publicUrl`, `signedReadUrl`, `assertStorageConfigured` (mocked S3 client & presigner). |
| [tests/unit/adminMiddleware.test.js](../../tests/unit/adminMiddleware.test.js) | Unit | `requireAdminRole` (non-admin, missing/inactive, role mismatch, match) and `resolveMe`. |
| [tests/unit/notificationsService.test.js](../../tests/unit/notificationsService.test.js) | Unit | `notify` (with/without `attachTo`), `notifyMany`, `db` passthrough. |
| [tests/unit/uploadMiddleware.test.js](../../tests/unit/uploadMiddleware.test.js) | Unit | Valid memory buffer upload, bad MIME 400, `LIMIT_FILE_SIZE` 400, `LIMIT_UNEXPECTED_FILE` 400. |
| [tests/integration/helpers/fakeStorage.js](../../tests/integration/helpers/fakeStorage.js) | Integration helper | In-memory `s3Client.send` stub + test env defaults for CI/local integration tests. |
| [tests/integration/foundations.integration.test.js](../../tests/integration/foundations.integration.test.js) | Integration | Removed models, `notify()` + `attachTo` in transaction, `requireAdminRole` against real DB, idempotent `seedSuperAdmin`. |
| [tests/integration/storage.neon.integration.test.js](../../tests/integration/storage.neon.integration.test.js) | Integration (opt-in) | `STORAGE_E2E=1` smoke test against a dedicated Neon branch (`saveFile` → `signedReadUrl` → `fetch` → `deleteFile`). |
