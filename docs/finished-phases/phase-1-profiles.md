# Phase 1 — Profiles: Users & Providers (Implemented)

> **Source plan:** [docs/implementations/phases/phase-1-profiles.md](../implementations/phases/phase-1-profiles.md)  
> **Public endpoints added:** 12 new endpoints across `/api/v1/users/*` and `/api/v1/providers/*` (plus `GET /api/v1/auth/me` extended with `created_at` and `provider.avg_rating`).

## Status & Verification Snapshot

- **Unit & Swagger tests:** `npm run test:unit` — **196/196 passed** (143 existing + 53 new Phase 1 unit tests across validators, policies, services, routes, and Swagger coverage).
- **Swagger static build:** `npm run docs:build` — passed (21 documented paths: 9 auth + 4 users + 8 providers).
- **Pending environment-dependent check:** `npm run test:integration` (no `.env.test` configured locally; `tests/integration/profiles.integration.test.js` is ready for PostgreSQL integration runs / CI).

---

## Added & Modified Files

### 1. Repositories (`src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/repositories/auth.js](../../src/repositories/auth.js) | Modified | Exported `publicUserSelect`; added `created_at` and `provider.avg_rating` to `findUserProfileById`; guarded `findUserByEmailOrPhone` so omitted email/phone fields are not added as empty Prisma `OR` clauses. |
| [src/repositories/users.js](../../src/repositories/users.js) | Added | `findById`, `list` (role/status/q filters + `findMany`/`count` transaction), `countActiveSuperAdmins`, `updateProfile`, `updateStatus`. |
| [src/repositories/providers.js](../../src/repositories/providers.js) | Added | `search` (visibility scope, trade/city/type/rating/rate/q filters, sort, `findMany`/`count` transaction), `findProfileById`, `isVerified` (reused by Phases 2, 3, and 7), `updateProfile` (atomic multi-table update replacing trades), `listDocs`, `findDoc`, `createDocs`, `deleteDoc`, `updateDocStatus` (concurrency-guarded `updateMany`). |

### 2. Policies (`src/policies/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/users.js](../../src/policies/users.js) | Added | `relationToUser`, `assertCanChangeUserStatus` (blocks self status changes and moderators acting on admin accounts). |
| [src/policies/providers.js](../../src/policies/providers.js) | Added | `relationToProvider`, `canViewProvider`, `canSeeContact`, `canViewDocs` (admin-only), `providerPermissions`, `providerScopeFor`. |

### 3. Validations (`src/validations/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/validations/userValidator.js](../../src/validations/userValidator.js) | Added | `userIdParams`, `listUsersQuery`, `updateMeSchema` (`.partial().strict()`), `userStatusSchema`. |
| [src/validations/providerValidator.js](../../src/validations/providerValidator.js) | Added | `providerIdParams`, `providerDocParams`, `myDocParams`, `searchProvidersQuery`, `updateProviderSchema` (`.partial().strict()`), `docStatusSchema`. |

### 4. Services (`src/services/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/users.js](../../src/services/users.js) | Added | `listUsers`, `getUser`, `updateMe` (reuses `assertUserIsNew` and `authService.getMe`), `changeStatus` (last-super-admin check, transactional status update + token revocation + `ACCOUNT_STATUS` notification, no reason field). |
| [src/services/providers.js](../../src/services/providers.js) | Added | `searchProviders` (strips contact info), `getProvider`, `updateMyProfile` (subtype guard), `listDocs` (admin-only), `getDocFile` (admin-only presigned private URL), `uploadDocs` (private bucket upload + `REJECTED -> PENDING` reset + storage rollback on failure), `deleteDoc` (blocked after `APPROVED`), `changeDocStatus` (guarded update + `DOC_STATUS` notification, no reason field). |

### 5. Controllers, Routes & App Mounting

| File | Action | Purpose |
|---|---|---|
| [src/controllers/users.js](../../src/controllers/users.js) | Added | Thin handlers: `updateMe`, `listUsers`, `getUser`, `changeStatus`. |
| [src/controllers/providers.js](../../src/controllers/providers.js) | Added | Thin handlers: `updateMyProfile`, `uploadDocs`, `deleteDoc`, `searchProviders`, `getProvider`, `listDocs`, `getDocFile` (`302` redirect), `changeDocStatus`. |
| [src/routes/users.js](../../src/routes/users.js) | Added | Mounted at `/api/v1/users`: `PATCH /me`, `GET /`, `GET /:userId`, `PATCH /:userId/status`. |
| [src/routes/providers.js](../../src/routes/providers.js) | Added | Mounted at `/api/v1/providers`: `PATCH /me`, `POST /me/docs`, `DELETE /me/docs/:docId`, `GET /`, `GET /:providerId`, `GET /:providerId/docs`, `GET /:providerId/docs/:docId/file`, `PATCH /:providerId/doc-status`. |
| [src/app.js](../../src/app.js) | Modified | Mounted `userRouter` at `/api/v1/users` and `providerRouter` at `/api/v1/providers`. |

### 6. OpenAPI / Swagger (`docs/yaml/`)

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/auth.yaml](../../docs/yaml/auth.yaml) | Modified | Added `created_at` to `PublicUser` and `avg_rating` (nullable string) to `ProviderProfile`. |
| [docs/yaml/users.yaml](../../docs/yaml/users.yaml) | Added | Tag **Users**, 4 paths, and schemas (`UpdateMeRequest`, `UserStatusRequest`, `UserSummary`, `UserDetail`, list/detail responses). |
| [docs/yaml/providers.yaml](../../docs/yaml/providers.yaml) | Added | Tag **Providers**, 8 paths (including multipart upload and `302` presigned redirect), and schemas (`ProviderCard`, `ProviderProfileDetail`, `ProviderPermissions`, `ProviderProfileView`, `UpdateProviderRequest`, `ProviderDoc`, `DocStatusRequest`). |

### 7. Tests (`tests/`)

| File | Scope | What it verifies |
|---|---|---|
| [tests/unit/userValidator.test.js](../../tests/unit/userValidator.test.js) | Unit | `updateMeSchema` strict/empty/email/phone checks, `listUsersQuery`, `userIdParams`, `userStatusSchema`. |
| [tests/unit/providerValidator.test.js](../../tests/unit/providerValidator.test.js) | Unit | `searchProvidersQuery` coercions & enums, `updateProviderSchema` duplicate trades & future `found_at`, UUID params & `docStatusSchema`. |
| [tests/unit/usersPolicy.test.js](../../tests/unit/usersPolicy.test.js) | Unit | `relationToUser`, self-change 403, moderator-on-admin 403, super-admin/moderator allowed cases. |
| [tests/unit/providersPolicy.test.js](../../tests/unit/providersPolicy.test.js) | Unit | Visibility matrix, contact visibility matrix, admin-only `canViewDocs`, permissions, list scope. |
| [tests/unit/usersService.test.js](../../tests/unit/usersService.test.js) | Unit | `updateMe` duplicate/own email, `listUsers`, `getUser` 404, `changeStatus` transitions, last super admin 409, transactional revoke + notify. |
| [tests/unit/providersService.test.js](../../tests/unit/providersService.test.js) | Unit | Scoped search + contact stripping, subtype mismatch 400, admin-only docs, `REJECTED -> PENDING` upload reset, rollback cleanup, `APPROVED` delete 409, guarded `changeDocStatus` concurrency 409. |
| [tests/unit/usersRoutes.test.js](../../tests/unit/usersRoutes.test.js) | Unit | 401/403/400 middleware wiring, moderator admin access, delegation. |
| [tests/unit/providersRoutes.test.js](../../tests/unit/providersRoutes.test.js) | Unit | 401/403/400 middleware wiring, `/me` resolution & static ordering, admin-only docs & `302` redirect. |
| [tests/unit/authService.test.js](../../tests/unit/authService.test.js) | Modified | Verifies `getMe` returns `created_at` and `provider.avg_rating`. |
| [tests/unit/authRoutes.test.js](../../tests/unit/authRoutes.test.js) | Modified | Exports `publicUserSelect` on mocked `repositories/auth.js`. |
| [tests/unit/swagger.test.js](../../tests/unit/swagger.test.js) | Modified | Asserts all 21 OpenAPI paths (9 auth + 4 users + 8 providers). |
| [tests/integration/profiles.integration.test.js](../../tests/integration/profiles.integration.test.js) | Integration | Full PostgreSQL lifecycle: pending provider hidden, PDF upload, admin-only docs + 302 redirect, approval + notification + delete 409, trade replacement, duplicate email 409, suspension revoking refresh token + notification, moderator-banning-super-admin 403. |
