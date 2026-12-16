# Cross-Domain Tests — Implementation Plan

> **Architecture & Rules:** [features_implementation_plan.md](./features_implementation_plan.md) · [ImplementationRules.md](./ImplementationRules.md) · [testing_ci_swagger_cycle.md](../technologies/testing_ci_swagger_cycle.md)

This plan defines a 4-stage workflow to validate all completed Shatably business logic across module boundaries through end-to-end user-story integration tests covering **Client**, **Provider** (`worker` and `contracting_company`), **Moderator**, and **Super Admin** journeys.

---

## 0. Mandatory Safety Rules (Zero Production DB & Zero Deployment)

> [!CAUTION]
> **Production Database & Deployment Blackout:** No command in this plan may read, connect to, migrate, seed, or mutate the production/Neon database in `.env`, live Neon Object Storage buckets, live SMTP servers, or any deployment target (Vercel / GitHub remotes).

To enforce this rule strictly throughout every stage:

1. **Never use `.env` for database commands:**
   - [prisma7.config.ts](../../prisma7.config.ts) executes `import "dotenv/config"`, which loads `.env` unless `DATABASE_URL_UNPOOLED` is **already set** in the shell environment.
   - Therefore, never run bare `npm run prisma:deploy`, `npm run prisma:migrate`, or `npm run prisma:seed`. When applying migrations to the disposable local test database, always pass explicit `localhost` / `127.0.0.1` test URLs in the command environment (or load `.env.test` explicitly first).
2. **Isolated disposable test database only (`.env.test`):**
   - Integration tests run via `npm run test:integration`, which loads `--env-file-if-exists=.env.test` (gitignored in [.gitignore](../../.gitignore)).
   - `.env.test` must point exclusively to a local disposable PostgreSQL database (e.g., `postgresql://postgres:postgres@127.0.0.1:5432/shatably_test`).
3. **Hard fail-safe guard in code (`assertSafeTestDatabase`):**
   - Every new cross-domain test file will call a startup guard that parses `process.env.DATABASE_URL_POOLED` (and `DATABASE_URL_UNPOOLED` if present) and aborts immediately unless:
     - Hostname is local/ephemeral (`127.0.0.1`, `localhost`, `::1`, or CI `postgres`), **and**
     - Database name explicitly contains `test` (e.g., `shatably_test`), **and**
     - `NODE_ENV === 'test'` and `STORAGE_E2E` is unset.
4. **Stub all external transports:**
   - Object storage: always stub S3 via [tests/integration/helpers/fakeStorage.js](../../tests/integration/helpers/fakeStorage.js) (`setupFakeStorage()`).
   - Email: always stub `transporter.sendMail` from [src/utils/email.js](../../src/utils/email.js).
5. **Zero deployment activity:**
   - Do not modify [vercel.json](../../vercel.json) or [.github/workflows/ci.yml](../../.github/workflows/ci.yml), do not invoke Vercel CLI, and do not push branches or trigger remote deployments.

---

## Workflow Overview

```mermaid
flowchart LR
  S1["Stage 1: Review Done Phases (Phases 0-8)"] --> S2["Stage 2: Check Baseline Tests (Unit + Swagger + Isolated Test DB)"]
  S2 --> S3["Stage 3: Write Cross-Domain User Stories & Integration Suites"]
  S3 --> S4["Stage 4: Run Per-Story & Full Integration Tests + Report"]
```

---

## Stage 1 — Review Documentation of Done Phases (Phases 0–8)

Audit all nine completed phase records under [`docs/finished-phases/`](../finished-phases/) against [prisma/schema.prisma](../../prisma/schema.prisma), [src/policies/transitions.js](../../src/policies/transitions.js), and existing single-phase tests in `tests/integration/` to verify cross-module contracts and avoid duplicating single-domain assertions.

### Completed Phase Inventory & Cross-Domain Seams to Verify

| Done Phase Doc | Core Capabilities | Key Cross-Domain Seams Exercised in User Stories |
|---|---|---|
| [phase-0-foundations.md](../finished-phases/phase-0-foundations.md) | `TRANSITIONS`, `runInTransaction`, `requireAdminRole`, `resolveMe`, `notify`/`notifyMany`, S3 storage helpers, `seedSuperAdmin` | Transactional notifications (`noti_id` attachment), live DB admin-role checks, private vs public bucket URL handling |
| [phase-1-profiles.md](../finished-phases/phase-1-profiles.md) | `/users` & `/providers` profiles, search, verification docs, user status (`ACTIVE`/`SUSPENDED`/`BANNED`) | Unverified provider lockout across search/apply/invite/chat; `REJECTED -> PENDING` doc reset on re-upload; token revocation on user suspension/ban |
| [phase-2-posts.md](../finished-phases/phase-2-posts.md) | `/posts` CRUD, photos, role-scoped listing, `/posts/recommended`, `CANCELLED` & `BANNED` cascades | Recommendation ranking after profile trade edits; post cancel/ban auto-rejecting pending applications & deleting pending invitations |
| [phase-3-hiring.md](../finished-phases/phase-3-hiring.md) | `/invitations` & `/applications`, `forPost` provider search flags, milestone sum/date checks | Applying auto-accepts matching `PENDING` invitation; accepting one application creates `Contract` + moves post to `IN_PROGRESS` while keeping other applications `PENDING` for multi-trade hiring |
| [phase-4-delivery.md](../finished-phases/phase-4-delivery.md) | `/contracts` & milestone transitions, contact sharing, auto-completion | Counterpart phone/email revealed on `GET /providers/:id` only after contract creation; `COMPLETED` milestone spawns `UNPAID` payment; post stays `IN_PROGRESS` until **all** contracts on the post complete |
| [phase-5-money.md](../finished-phases/phase-5-money.md) | `/payments` scoped list, private proof upload, `302` presigned view, admin review | Provider sees payment status/amounts (`fee_amount`, `total_amount`) but cannot access proof (`403`/`404`); rejection + re-upload cleans old S3 key; approval sets `paid_at` |
| [phase-6-trust.md](../finished-phases/phase-6-trust.md) | `/reviews` + `/contracts/:id/review`, `recomputeProviderRating`, `/providers/me/portfolio` | `canReview` unlocks only on `COMPLETED` contract; review create/edit/unpublish/republish updates `providers.avg_rating` live; portfolio items require `COMPLETED` contract (1:1) |
| [phase-7-communication.md](../finished-phases/phase-7-communication.md) | `/notifications` (`unread-count`, `read`) & `/chats` (Rule 5 spam guard, Rule 6 admin blackout, burst dedup) | Provider blocked from starting chat without prior application/invitation; burst messages create 1 unread `NEW_MESSAGE` until `PATCH /chats/:id/read`; **all admins (Moderator & Super Admin) get `403` on `/chats/*`** |
| [phase-8-admin.md](../finished-phases/phase-8-admin.md) | `/admin/admins`, `/admin/stats` (`get_financial_summary`, `get_monthly_revenue`), `/admin/reports/:type` (JSON/CSV) | Live role demotion (`SUPER_ADMIN -> MODERATOR`) revokes `/admin/*` immediately without waiting for JWT expiry; payment `COMPLETED -> REJECTED` clears `paid_at` and shifts fee back to `outstandingRevenue`; CSV formula-injection escaping |

### Stage 1 Deliverable
- Verification checklist confirming every seam above is mapped to at least one cross-domain user story in Stage 3, plus noting known nuances from finished-phase docs (e.g., running unit tests with `TZ=UTC` for `tests/unit/applicationValidator.test.js:66`, and parallel test DB isolation using unique email domains and isolated historical date windows for `/admin/stats`).

---

## Stage 2 — Check Baseline Tests

Before writing new tests, establish a clean baseline across existing unit tests, OpenAPI specs, and existing domain integration tests on a **local disposable test database**.

### Step 2.1 — Unit Tests & Swagger Build (No DB Connection)
1. Run `npm run prisma:generate` (with a local dummy `DATABASE_URL_UNPOOLED` in the command environment so `.env` is not relied upon).
2. Run `TZ=UTC` unit & Swagger validation suite (`npm run test:unit`) and confirm all 571+ existing unit tests pass.
3. Run `npm run docs:build` and confirm all 61 OpenAPI paths build with zero unresolved `$ref`s.

### Step 2.2 — Isolated Local Test PostgreSQL Setup & Baseline Integration Suite
1. Verify local PostgreSQL availability (local service or Docker `postgres:16-alpine` on `127.0.0.1`) and create/prepare a dedicated disposable `shatably_test` database.
2. Create or verify local gitignored `.env.test` pointing **only** to `127.0.0.1` / `shatably_test` (never copying credentials or hosts from `.env`).
3. Apply committed migrations (`prisma/migrations/*`, including `get_financial_summary` and `get_monthly_revenue`) to `shatably_test` by explicitly setting `DATABASE_URL_UNPOOLED` to the local `shatably_test` URL before running `npx prisma migrate deploy`.
4. Run existing baseline integration tests (`npm run test:integration`, excluding opt-in `STORAGE_E2E`) and confirm all existing domain suites pass cleanly.

> [!IMPORTANT]
> If no local PostgreSQL instance is running on the machine during Stage 2.2, pause and confirm how the developer wants to run the local disposable test DB (local Postgres service or Docker container) rather than ever falling back to any remote/Neon URL.

---

## Stage 3 — Write Cross-Domain User Stories & Integration Tests

Document the user stories formally and implement them as real HTTP + PostgreSQL integration suites using `http.createServer(app)` + `fetch()` + cookie sessions.

### 3.1 User Stories Catalogue

#### Group A: Client & Provider Workflows

- **`US-CP-01` — Full Single-Hire Marketplace Lifecycle (Signup → Verification → Recommendation → Chat → Contract → Delivery → Payment → Review & Portfolio)**
  - **Actors:** Fresh Client (`POST /auth/signup/client`), Fresh Worker Provider (`POST /auth/signup/provider`, `PLUMBING` + `TILING`), Moderator (doc & payment verification).
  - **Story Flow:**
    1. Both actors sign up via real `/auth/signup/*` endpoints and update their profiles (`PATCH /users/me`, `PATCH /providers/me`).
    2. Client creates a multipart job post (`POST /posts` with photos & `PLUMBING`). While still `PENDING`, Provider is hidden from `GET /providers`, cannot chat, and gets `403` when attempting to apply.
    3. Provider uploads verification PDF (`POST /providers/me/docs`); Moderator approves (`PATCH /providers/:id/doc-status` → `APPROVED`); Provider sees unread `DOC_STATUS` notification and marks it read.
    4. Provider discovers the post via `GET /posts/recommended`, verifies `permissions.canApply === true` on `GET /posts/:postId`, and applies with 2 milestones (`POST /posts/:postId/applications`). Client receives `NEW_APPLICATION`.
    5. Before hiring, Client checks `GET /providers/:providerId` (contact email/phone hidden, `canChat: true`), opens chat (`POST /chats`), exchanges burst messages with Provider (verifying 1 deduplicated `NEW_MESSAGE` notification), and marks chat read (`PATCH /chats/:id/read`).
    6. Client accepts application (`PATCH /applications/:id/status` → `ACCEPTED`) → `Contract` becomes `ACTIVE`, `JobPost` becomes `IN_PROGRESS`, Provider receives `APPLICATION_STATUS`, and counterpart email/phone are now visible on `GET /providers/:providerId` and `GET /contracts/:contractId`.
    7. Milestone 1 goes `IN_PROGRESS → SUBMITTED → REJECTED (with reason) → SUBMITTED → COMPLETED` → spawns `Payment 1` (`UNPAID`, `10%` fee, exact `fee_amount` & `total_amount`); Client uploads proof (`PENDING_VERIFICATION`); Provider can see payment status on `GET /payments` but gets `403` on `GET /payments/:id/verification`; Moderator checks `302` presigned redirect and approves (`COMPLETED`, `paid_at` set).
    8. Milestone 2 goes `SUBMITTED → COMPLETED` → spawns `Payment 2`, **auto-completes `Contract`**, and **auto-completes `JobPost`**, flipping `permissions.canReview` to `true`. Moderator approves `Payment 2`.
    9. Client submits 5-star review (`POST /contracts/:id/review`) → `providers.avg_rating` updates to `"5.00"` on `GET /auth/me` and `GET /providers/:id`. Provider creates a portfolio item with images from the completed contract (`POST /providers/me/portfolio` + `.../images`) and verifies public visibility (`portfolioCount: 1`) and duplicate-portfolio-per-contract `409` rejection.

- **`US-CP-02` — Multi-Trade Renovation with Invitations, Dual Contracts (Company + Worker), Chat Spam Guard & Gated Post Completion**
  - **Actors:** Client A, Client B (isolation check), Verified Contracting Company (`GYPSUM_BOARD`), Verified Worker (`ELECTRICAL`), Third Verified Provider (`ELECTRICAL`), Unrelated Verified Provider (spam check).
  - **Story Flow:**
    1. Client A creates a 2-trade post (`GYPSUM_BOARD` + `ELECTRICAL`). Client B gets `404` trying to view Client A's post.
    2. Client A searches `GET /providers?forPost=:postId`, sees `canInvite: true`, and invites Contracting Company and Third Provider (`POST /posts/:id/invitations`).
    3. Third Provider declines (`PATCH /invitations/:id/status` → `DECLINED` with reason → `INVITATION_STATUS` to Client A).
    4. Unrelated Provider (no application/invitation with Client A) attempts `POST /chats` with Client A and is blocked with `403` (Rule 5), while Contracting Company succeeds (`201`).
    5. Contracting Company applies (`POST /posts/:id/applications`) → **auto-transitions its `PENDING` invitation to `ACCEPTED`**. Worker applies independently and edits their `PENDING` application bid & milestones (`PATCH /applications/:id`).
    6. Client A accepts Contracting Company (`Contract 1 ACTIVE`, Post `IN_PROGRESS`), verifying Worker's application stays `PENDING` (Rule 3). Client A then accepts Worker (`Contract 2 ACTIVE`).
    7. Contracting Company completes all milestones on `Contract 1` → `Contract 1` transitions to `COMPLETED` (allowing Client A to review `Contract 1` and Company to publish portfolio immediately), **while `JobPost` stays `IN_PROGRESS`** because `Contract 2` is still `ACTIVE`.
    8. Worker completes all milestones on `Contract 2` → `Contract 2` becomes `COMPLETED` **and `JobPost` now auto-transitions to `COMPLETED`**.

- **`US-CP-03` — Recovery & Cancellation Journeys (Doc Rejection Re-upload, Post Cancel Cascade, Payment Proof Re-upload & Password Session Revocation)**
  - **Actors:** Client, Provider 1 (doc rejected → re-uploaded), Provider 2 (pending applicant), Provider 3 (pending invitee), Moderator.
  - **Story Flow:**
    1. Provider 1 uploads doc → Moderator sets `REJECTED` → Provider 1 uploads replacement doc (`POST /providers/me/docs`) → `doc_status` resets `REJECTED → PENDING` → Moderator sets `APPROVED` → attempting `DELETE /providers/me/docs/:docId` now returns `409`.
    2. Client creates Post 1; Provider 2 applies (`PENDING`); Client invites Provider 3 (`PENDING`). Client cancels Post 1 (`PATCH /posts/:id/status` → `CANCELLED`) → Provider 2's application becomes `REJECTED` (`APPLICATION_STATUS`), Provider 3's invitation is deleted (`INVITATION_STATUS`), unrelated providers get `404` on Post 1, while Provider 2 can still view Post 1 with `canApply: false`.
    3. On Post 2 (active contract, milestone completed), Client uploads blurry proof → Moderator rejects with reason (`REJECTED`) → Client re-uploads new proof (`POST /payments/:id/verification`), verifying old private S3 object key is deleted from `fakeStorage` and status resets to `PENDING_VERIFICATION` → Moderator approves (`COMPLETED`).
    4. Client changes password (`POST /auth/change-password`) → old `refreshToken` cookie fails `POST /auth/refresh` (`401`), and Client logs back in with the new password.

---

#### Group B: Moderator & Super Admin Workflows

- **`US-ADM-01` — Moderator End-to-End Dashboard Operations & Strict Privilege Red Lines**
  - **Actors:** Super Admin (provisions Moderator), Moderator, Client, Provider, Flagged User.
  - **Story Flow:**
    1. Super Admin creates Moderator (`POST /admin/admins`); Moderator logs in and verifies `GET /auth/me` returns `role: 'admin'` and `admin_role: 'MODERATOR'`.
    2. **Docs Tab:** Moderator filters `GET /providers?doc_status=PENDING`, inspects `GET /providers/:id/docs` and `302` presigned `GET /providers/:id/docs/:docId/file`, and approves provider docs.
    3. **Posts Tab:** Moderator lists all posts (`GET /posts?status=OPEN`), bans a policy-violating post (`PATCH /posts/:id/status` → `BANNED` with reason, verifying pending apps rejected, pending invites deleted, and owner notified via `POST_STATUS`), then unbans (`BANNED → OPEN`).
    4. **Contracts / Milestones Override:** On an active disputed contract, Moderator performs an admin milestone override and terminates the contract (`PATCH /contracts/:id/status` → `TERMINATED`), verifying both parties are notified and further milestone updates fail with `409`.
    5. **Payments & Reviews Tabs:** On a second completed contract with a published 1-star abusive review (`avg_rating = "1.00"` alongside another 5-star contract → `"3.00"`), Moderator approves payment proof (`PATCH /payments/:id/status` → `COMPLETED`) and unpublishes the abusive review (`PATCH /reviews/:id/status` → `UNPUBLISHED`) → verifies `avg_rating` immediately recomputes to `"5.00"` and unpublished review is hidden from public `GET /reviews` and provider's `GET /contracts/:id`, but remains visible in Moderator's `GET /reviews`.
    6. **Users Tab & Immediate Token Revocation:** Moderator suspends Flagged User (`PATCH /users/:id/status` → `SUSPENDED`) → `ACCOUNT_STATUS` notification recorded and Flagged User's refresh token immediately rejected (`401`/`403`).
    7. **Moderator Forbidden Boundaries (`403` Matrix):**
       - Cannot suspend/ban another Moderator or Super Admin (`PATCH /users/:adminId/status` → `403`) or self (`403`).
       - Cannot access any chat endpoint (`GET /chats`, `POST /chats`, `GET /chats/:id/messages`, `POST /chats/:id/messages`, `PATCH /chats/:id/read` → all `403`).
       - Cannot access any super-admin route (`GET /admin/admins`, `POST /admin/admins`, `PATCH /admin/admins/:id/role`, `GET /admin/stats`, `GET /admin/reports/users` → all `403`).

- **`US-ADM-02` — Super Admin Governance, Live Role Demotion, Financial Stored Procedures & Reports Audit**
  - **Actors:** Super Admin 1, Admin 2 (created as `SUPER_ADMIN` → demoted to `MODERATOR` → `SUSPENDED`), Client, Provider.
  - **Story Flow:**
    1. Super Admin 1 creates Admin 2 as `SUPER_ADMIN` (`POST /admin/admins`) and verifies `GET /admin/admins` lists both without `password` hashes; Admin 2 successfully calls `GET /admin/stats`.
    2. **Zero-Lag Demotion & Suspension:** While Admin 2 retains the same valid 15-minute `accessToken` cookie, Super Admin 1 demotes Admin 2 to `MODERATOR` (`PATCH /admin/admins/:id/role`) → Admin 2's next `GET /admin/stats` immediately returns `403`, while `GET /users` still returns `200`. Super Admin 1 then suspends Admin 2 (`PATCH /users/:id/status` → `SUSPENDED`) → Admin 2's next `GET /users` immediately returns `403`.
    3. **Super Admin Chat Privacy Rule:** Confirm active Super Admin 1 also gets `403` across `/chats/*` (Rule 6).
    4. **End-to-End Financial & Platform Stats Verification (Parallel-Safe Date Window `2005-01-01`..`2005-03-31`):**
       - Execute real API flows creating 2 contracts and 3 completed milestones (`4000.00`, `6000.00`, `2000.00` at `10%` fee):
         - Payment A (`4000.00` + `400.00` fee): approved `COMPLETED` in Jan 2005.
         - Payment B (`6000.00` + `600.00` fee): approved `COMPLETED` in Feb 2005, then corrected by Super Admin `COMPLETED → REJECTED` (verifying `paid_at` resets to `null`).
         - Payment C (`2000.00` + `200.00` fee): left `PENDING_VERIFICATION` in Feb 2005.
       - Call `GET /admin/stats?from=2005-01-01&to=2005-03-31` and verify exact platform counts (`posts`, `contracts`, `payments`, `applications.acceptanceRate`) and exact PostgreSQL stored-routine `finance` numbers (`totalCollected: "4400.00"`, `totalProviderPayouts: "4000.00"`, `totalRevenue: "400.00"`, `outstandingRevenue: "800.00"`, and `monthly` breakdown across `2005-01`, `2005-02`, `2005-03`).
    5. **Reports Audit (JSON & CSV Injection Safety):**
       - Export `GET /admin/reports/users`, `posts`, `contracts`, and `payments` in `format=json` and `format=csv`.
       - Include a post title starting with `=1+1` (e.g., `=1+1 Villa wiring`) and assert the CSV export prepends `'` to neutralize spreadsheet formula execution while keeping UTF-8 BOM, RFC-4180 headers, and exact row counts matching JSON.

---

### 3.2 Planned Files to Add

| File | Purpose |
|---|---|
| `docs/implementations/cross_domain_tests.md` | Saved copy of this implementation plan & user stories specification in the repository docs |
| `tests/integration/helpers/crossDomainHelpers.js` | `assertSafeTestDatabase()`, test HTTP server lifecycle (`setupFakeStorage` + `transporter.sendMail` mock + `connectDB`/`disconnectDB`), multi-actor cookie client helper, and `Restrict`-safe cleanup helper |
| `tests/integration/cross-domain-client-provider.integration.test.js` | Integration tests for `US-CP-01`, `US-CP-02`, and `US-CP-03` (isolated `@xd-cp.test.shatably.local` domain) |
| `tests/integration/cross-domain-admin-moderation.integration.test.js` | Integration tests for `US-ADM-01` and `US-ADM-02` (isolated `@xd-adm.test.shatably.local` domain & `2005` stats window) |
| `docs/reports/cross-domain-tests-report.md` | Execution report recording baseline results, per-story test outcomes, and any defects discovered/fixed |

*(No production `src/` or `prisma/` files will be modified unless a genuine cross-domain bug is uncovered during Stage 4 — and if any bug is found, it will follow [ImplementationRules.md](./ImplementationRules.md) and never touch production DB or deployment.)*

---

## Stage 4 — Run Integration Tests for Every User Story & Report

1. **Per-Story Targeted Execution:**
   - Run `cross-domain-client-provider.integration.test.js` (`US-CP-01`, `US-CP-02`, `US-CP-03`) against the local disposable `shatably_test` PostgreSQL DB and verify every HTTP response, cookie transition, notification row, fake-storage object, and DB state assertion passes.
   - Run `cross-domain-admin-moderation.integration.test.js` (`US-ADM-01`, `US-ADM-02`) against `shatably_test` and verify every moderation override, `403` boundary, live role demotion, stored-procedure calculation, and CSV/JSON report assertion passes.
2. **Full Parallel Regression Suite:**
   - Run the complete integration suite (`npm run test:integration`) so all 10 existing phase files + the 2 new cross-domain files execute concurrently against `shatably_test`, confirming zero cross-file collisions or race conditions.
   - Re-run `TZ=UTC` `npm run test:unit` and `npm run docs:build` to guarantee nothing regressed.
3. **Final Verification Report:**
   - Write `docs/reports/cross-domain-tests-report.md` summarizing baseline counts, all 5 user story results, endpoints covered across Phases 0–8, and confirmation that zero production database or deployment resources were accessed.
