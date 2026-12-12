# Phase 2 — Posts (Implemented)

> **Source plan:** [docs/implementations/phases/phase-2-posts.md](../implementations/phases/phase-2-posts.md)  
> **Public endpoints added:** 8 new endpoints under `/api/v1/posts/*` (one router for every role; no per-role routes).

## Status & Verification Snapshot

- **Unit & Swagger tests:** `npm run test:unit`: **261/261 passed** (196 existing + 65 new Phase 2 unit tests across validator, policy, service and routes, plus 8 new Swagger path assertions).
- **Swagger static build:** `npm run docs:build`: passed (27 documented paths: 9 auth + 4 users + 8 providers + 6 posts; the 8 posts operations share those 6 path entries).
- **Prisma query shapes:** every new repository query passes Prisma client validation (checked against an unreachable DB: each call failed only on the connection, never with `PrismaClientValidationError`).
- **Pending environment-dependent check:** `npm run test:integration` (no `.env.test` configured locally; `tests/integration/posts.integration.test.js` is ready for PostgreSQL integration runs / CI).
- **Schema:** no change (Phase 0 already converted `JobPostTrade.type` to `trade_types` and indexed `job_posts(status, created_at)`).

---

## Added & Modified Files

### 1. Repositories (`src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/repositories/posts.js](../../src/repositories/posts.js) | Added | `findById`, `list` (`postedBy`, `statuses`, `trade`, `city`, `property_type`, `minBudget`, `maxBudget`, `q`, `sort` = `newest` / `budget_high` / `budget_low`; `findMany`/`count` transaction), `listOpenByTrades` (recommendation candidates, newest 100), `countPhotos`, `findPhoto`, `create` (nested trades + photos in one call), `update` (scalar update + trade replacement in one transaction), `updateStatusGuarded` (`updateMany` status guard), `addPhotos`, `deletePhoto`. |
| [src/repositories/applications.js](../../src/repositories/applications.js) | Added | Created here for Phase 2 needs only; **Phase 3 extends this file**: `findByPostAndProvider`, `listPostIdsForProvider`, `countAcceptedForPost`, `listPendingForPost`, `rejectPendingForPost`. |
| [src/repositories/invitations.js](../../src/repositories/invitations.js) | Added | Created here for Phase 2 needs only; **Phase 3 extends this file**: `findByPostAndProvider`, `listPendingForPost`, `deletePendingForPost`. |

### 2. Policies (`src/policies/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/posts.js](../../src/policies/posts.js) | Added | `relationToPost` (`ACTORS.ADMIN` / `OWNER` / `PROVIDER` / `NONE`), `canViewPost` (owner/admin all; provider OPEN or with an application/invitation; other clients never), `postPermissions` (`canEdit`, `canInvite`, `canAddPhotos`, `canViewApplications`, `canApply`, `canWithdraw`, `allowedStatuses`), `postScopeFor(viewer, { status })` (client → own; provider → OPEN; admin → all, `status` filter honoured for admins only), `rankRecommended` (pure: +2 same city, +1 per matching trade, newest tie-break, top `RECOMMENDED_POSTS_LIMIT`). |

### 3. Validations (`src/validations/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/validations/postValidator.js](../../src/validations/postValidator.js) | Added | `postIdParams`, `postPhotoParams`, `listPostsQuery` (`minBudget ≤ maxBudget` refine), `createPostSchema`, `updatePostSchema` (`.partial()` + non-empty refine), `postStatusSchema`. `trades` accepts an array or a multipart JSON string; malformed JSON yields 400 `Trades must be valid JSON`; duplicate types are rejected. |

### 4. Services (`src/services/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/posts.js](../../src/services/posts.js) | Added | `listPosts`, `listRecommended`, `getPost` (`{ post, permissions }`), `createPost` (public-bucket photos, storage rollback when the DB write fails), `updatePost` (owner + OPEN + no accepted application), `changeStatus` (transitions table, guarded update, `SIDE_EFFECTS` in one transaction), `addPhotos` (≤ 10 in total), `deletePhoto` (row, then object). Responses expose `photos[].url` built with `publicUrl(key)`; the stored key is never returned. |

**Status side effects (inside the status transaction):**

| → Status | Effects |
|---|---|
| `CANCELLED` | Pending applications → `REJECTED` + `APPLICATION_STATUS` to each applicant; pending invitations deleted + `INVITATION_STATUS` to each invitee. |
| `BANNED` | Same as `CANCELLED`, plus `POST_STATUS` to the owner (includes `reason`). |
| `OPEN` (admin unban) | `POST_STATUS` to the owner. |
| `COMPLETED` | None. |

### 5. Controllers, Routes & App Mounting

| File | Action | Purpose |
|---|---|---|
| [src/controllers/posts.js](../../src/controllers/posts.js) | Added | Thin handlers: `listPosts`, `listRecommended`, `createPost` (201), `getPost`, `updatePost`, `changeStatus`, `addPhotos` (201), `deletePhoto` (204). |
| [src/routes/posts.js](../../src/routes/posts.js) | Added | Mounted at `/api/v1/posts`: `GET /`, `GET /recommended` (before `/:postId`), `POST /` (multipart), `GET /:postId`, `PATCH /:postId`, `PATCH /:postId/status`, `POST /:postId/photos`, `DELETE /:postId/photos/:photoId`. |
| [src/app.js](../../src/app.js) | Modified | Mounted `postRouter` at `/api/v1/posts`. |

### 6. OpenAPI / Swagger (`docs/yaml/`)

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/posts.yaml](../../docs/yaml/posts.yaml) | Added | Tag **Posts**, 8 operations, `PostIdPath` parameter, and schemas `JobPostStatus`, `Post`, `PostTradeNeed`, `PostPhoto`, `PostClient`, `PostPermissions`, `PostDetails`, `CreatePostRequest` (multipart, `trades` as a JSON string), `CreatePostJsonRequest`, `UpdatePostRequest`, `PostStatusRequest`, and the list / items / single / details responses (`PageMeta` for paginated lists). Documents that `status` filtering is admin-only. |

### 7. Tests (`tests/`)

| File | Scope | What it verifies |
|---|---|---|
| [tests/unit/postValidator.test.js](../../tests/unit/postValidator.test.js) | Unit | `trades` as array and JSON string, malformed JSON message, duplicates / empty / missing trades, bad type & count, title length 150, budget > 0, partial update, `minBudget > maxBudget`, UUID params, status enum. |
| [tests/unit/postsPolicy.test.js](../../tests/unit/postsPolicy.test.js) | Unit | `relationToPost`; `canViewPost` for owner / other client / provider (OPEN vs CANCELLED with or without an application or invitation) / admin; every `permissions` flag per status and role; `postScopeFor` per role; `rankRecommended` (city bonus, trade count, recency tie-break, limit). |
| [tests/unit/postsService.test.js](../../tests/unit/postsService.test.js) | Unit | Scope wins over `postedBy`; admin-only `status`; recommendations (no trades, exclusions, ranking); hidden → 404; `canApply` / `canEdit` context; storage rollback via `deleteFiles` when `create` throws (`storage.js` mocked); edit 409s; cancel side effects in one `runInTransaction`; ban notifies owner with reason; guarded update 409; 403 / 404 on status; photo limit across existing + new; photo ownership 404. |
| [tests/unit/postsRoutes.test.js](../../tests/unit/postsRoutes.test.js) | Unit | 401 without a cookie; provider `POST /posts` 403; `/recommended` not treated as an id; invalid UUID 400; multipart create reaches the service with parsed fields and files; malformed trades JSON 400; unsupported file type 400; PATCH / status / photo route guards. |
| [tests/unit/swagger.test.js](../../tests/unit/swagger.test.js) | Modified | Asserts the 8 new posts operations (29 operations in total). |
| [tests/integration/posts.integration.test.js](../../tests/integration/posts.integration.test.js) | Integration | Multipart create with 2 photos + 2 trades (DB rows, fake public-bucket objects, public URLs); verified vs unverified provider visibility and `canApply`; other client 404; owner cancel (pending application rejected, invitation deleted, notifications, provider 404); admin ban with reason → owner `POST_STATUS`, then re-open; trade replacement on edit; 10-photo cap 409; photo delete removes row and object. |
