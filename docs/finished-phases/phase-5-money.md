# Phase 5 — Money: Payments (Implemented)

> **Source plan:** [docs/implementations/phases/phase-5-money.md](../implementations/phases/phase-5-money.md)  
> **Public endpoints added:** 4 new endpoints under `/api/v1/payments/*`. There is one router for every role and no per-role routes.

## Status & Verification Snapshot

- **Phase 5, contracts policy, and Swagger unit tests:** **44/44 passed** covering `paymentValidator`, `paymentsPolicy`, `paymentsService`, `paymentsRoutes`, `contractsPolicy` (after `canUploadPayment` delegation), and `swagger.test.js`.
- **Full unit suite:** `npm run test:unit`: **416/417 passed** (the 1 unrelated failure is the pre-existing midnight timezone check in `tests/unit/applicationValidator.test.js:66`).
- **Swagger static build:** `npm run docs:build` passed with **42 documented paths**. All 391 `$ref` pointers in the merged spec resolve.
- **Prisma query shapes:** all 7 repository queries in `src/repositories/payments.js` (`findById`, `findByMilestoneIds`, `list` with full/empty filters, `create`, `setProofGuarded`, `reviewGuarded`) pass Prisma Client schema validation (checked against an unreachable DB URL: zero `PrismaClientValidationError`).
- **Rules sweep (§10.2):** no `prisma` import outside `src/repositories/`, no `console.*` in `src/`, no `try/catch` in `src/controllers/payments.js`, every route in `src/routes/payments.js` has `@desc`/`@route`/`@access` (4/4), and no hardcoded role/status literals in the new policy/service/routes.
- **Pending environment-dependent check:** `npm run test:integration` was not run because no `.env.test` is configured locally. [tests/integration/payments.integration.test.js](../../tests/integration/payments.integration.test.js) is ready for PostgreSQL integration runs and CI.
- **Schema:** no change (`Payment` already has `fee_percent`, `verification_img`, `approved_by_admin_id`, `status`, and `created_at`).

---

## Added & Modified Files

### 1. Repositories (`src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/repositories/payments.js](../../src/repositories/payments.js) | Extended | Kept Phase 4 `create` and `findByMilestoneIds`. Added `paymentInclude` projection, `findById(p_id, db)`, `list({ clientId, providerId, status, contractId, page, limit })` (merges nested `milestone.application` filters safely and runs `findMany`/`count` in `prisma.$transaction`), `setProofGuarded(p_id, fromStatuses, verification_img, db)`, and `reviewGuarded(p_id, from, { status, approved_by_admin_id }, db)`. |

### 2. Policies (`src/policies/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/payments.js](../../src/policies/payments.js) | Added | `UPLOADABLE_PAYMENT_STATUSES`, `relationToPayment` (reuses `relationToContract`), `canViewPayment`, `canViewProof` (client or admin only — never provider), `paymentScopeFor` (client/provider/admin, fail-closed on unknown roles), and `paymentPermissions` (`canUploadProof`, `canViewProof`, `allowedStatuses`). |
| [src/policies/contracts.js](../../src/policies/contracts.js) | Updated | Delegated `milestonePermissions().canUploadPayment` to `paymentPermissions(...).canUploadProof` so the rule lives once. |

### 3. Validations (`src/validations/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/validations/paymentValidator.js](../../src/validations/paymentValidator.js) | Added | `paymentIdParams`, `listPaymentsQuery` (`paginationQuery` + optional `PaymentStatus` and `contractId` UUID), and `paymentStatusSchema` (`statusBody(PaymentStatus)` requiring non-empty `reason` when `status === REJECTED`). |

### 4. Services (`src/services/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/payments.js](../../src/services/payments.js) | Added | `listPayments` (viewer scope wins, Decimal-computed `fee_percent`/`fee_amount`/`total_amount`/`milestone.amount` as 2-decimal strings, `hasProof`, never leaks `verification_img`), `uploadProof` (private bucket upload to `payment-proofs`, guarded update with rollback cleanup, deletes old proof after success, no admin notification), `getProofFile` (404 when hidden/provider/missing proof, returns presigned `signedReadUrl`), and `reviewPayment` (admin transitions `PENDING_VERIFICATION → COMPLETED/REJECTED` and `COMPLETED → REJECTED`, transactional guarded update + `REVIEW_EFFECTS` notifications). |

### 5. Controllers, Routes & App Wiring

| File | Action | Purpose & Exports |
|---|---|---|
| [src/controllers/payments.js](../../src/controllers/payments.js) | Added | Thin handlers: `listPayments`, `uploadProof`, `getProofFile` (`res.redirect(302, url)`), and `reviewPayment`. |
| [src/routes/payments.js](../../src/routes/payments.js) | Added | `verifyAuth` + role guards: `GET /` (`allowedTo(CLIENT, PROVIDER, ADMIN)`), `POST /:paymentId/verification` (`allowedTo(CLIENT)` + `uploadImage('proof')`), `GET /:paymentId/verification` (`allowedTo(CLIENT, ADMIN)`), and `PATCH /:paymentId/status` (`requireAdminRole()`). |
| [src/app.js](../../src/app.js) | Updated | Mounted `/api/v1/payments`. |

### 6. OpenAPI Documentation (`docs/yaml/`)

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/payments.yaml](../../docs/yaml/payments.yaml) | Added | Tag **Payments** (documents client-pays-platform model), 4 paths, `PaymentIdPath`, `PaymentPermissions`, `PaymentListItem`, `PaymentStatusRequest`, `PaymentListResponse`, and `PaymentResponse`. |

### 7. Tests (`tests/`)

| File | Kind | Coverage |
|---|---|---|
| [tests/unit/paymentValidator.test.js](../../tests/unit/paymentValidator.test.js) | Unit | UUID params, list filters, `REJECTED` without/whitespace-only reason → error, status enum. |
| [tests/unit/paymentsPolicy.test.js](../../tests/unit/paymentsPolicy.test.js) | Unit | Relations, provider hidden from proof (`canViewProof: false`), `canUploadProof` matrix, admin `allowedStatuses`, and role scopes. |
| [tests/unit/paymentsService.test.js](../../tests/unit/paymentsService.test.js) | Unit | Scoped listing without `verification_img`, provider/admin upload 403, invalid status 409, proof replacement & orphan cleanup on guarded failure, provider proof fetch 404, approval/rejection/correction notifications in transaction. |
| [tests/unit/paymentsRoutes.test.js](../../tests/unit/paymentsRoutes.test.js) | Unit | 401/403/400 wiring, wrong MIME type 400, provider blocked with 403 on `GET …/verification`, `302` redirect, inactive admin 403, active moderator allowed. |
| [tests/unit/swagger.test.js](../../tests/unit/swagger.test.js) | Unit | Added all 4 `/api/v1/payments*` paths. |
| [tests/integration/payments.integration.test.js](../../tests/integration/payments.integration.test.js) | Integration | End-to-end PostgreSQL flow from completed milestone through scoped listing, PNG upload to fake private storage, provider 403, admin 302 presigned URL, rejection + notification, re-upload replacing old object, and approval setting `approved_by_admin_id` + notifying both parties. |
