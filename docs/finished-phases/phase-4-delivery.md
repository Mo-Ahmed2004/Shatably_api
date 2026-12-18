# Phase 4 — Delivery: Contracts & Milestones (Implemented)

> **Source plan:** [docs/implementations/phases/phase-4-delivery.md](../implementations/phases/phase-4-delivery.md)  
> **Public endpoints added:** 4 new endpoints under `/api/v1/contracts/*`, plus the Phase 1 extension where `GET /api/v1/providers/:providerId` shares contact info with clients who share a contract with that provider. There is one router for every role and no per-role routes.

## Status & Verification Snapshot

- **Unit & Swagger tests:** `npm run test:unit`: **383/383 passed** (346 existing + 37 new/updated tests covering `utils/money.js`, `contractValidator`, `contractsPolicy`, `contractsService`, `contractsRoutes`, `providersService` contact sharing, and Swagger path assertions).
- **Swagger static build:** `npm run docs:build` passed with **39 documented paths**. All 357 `$ref` pointers in the merged spec resolve.
- **Prisma query shapes:** all 11 new/extended repository queries in `contracts.js`, `milestones.js`, and `payments.js` pass Prisma Client schema validation (checked against an unreachable DB URL: zero `PrismaClientValidationError`).
- **Rules sweep (§10.2):** no `prisma` import outside `src/repositories/`, no `console.*` in `src/`, no `try/catch` in controllers, every route in `src/routes/contracts.js` has `@desc`/`@route`/`@access` (4/4), and no hardcoded role/status string literals in the new services or policies.
- **Pending environment-dependent check:** `npm run test:integration` was not run because no `.env.test` is configured locally. [tests/integration/delivery.integration.test.js](../../tests/integration/delivery.integration.test.js) is ready for PostgreSQL integration runs and CI.
- **Schema:** no change (Phase 0 already added `MilestoneStatus.COMPLETED` and `contracts.created_at`).

---

## Added & Modified Files

### 1. Utilities (`src/utils/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/utils/money.js](../../src/utils/money.js) | Added | Decimal-safe money helpers using `Prisma.Decimal`: `feeAmount(amount, feePercent)`, `totalAmount(amount, feePercent)`, and `formatMoney(decimal)` (shared with Phase 5 payments). |

### 2. Repositories (`src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/repositories/contracts.js](../../src/repositories/contracts.js) | Extended | Kept Phase 3 `create`. Added projections `contractListInclude` and `contractDetailsInclude` (application, post, client/provider contact user selects, milestones ordered by `due_date` with `payment`, and `review`). Added `findDetails`, `list` (scoped by `clientId` / `providerId`, optional `status`, `findMany`/`count` transaction), `countActiveOrIncompleteForPost`, `existsBetween`, and `updateStatusGuarded`. |
| [src/repositories/milestones.js](../../src/repositories/milestones.js) | Added | `findById(m_id, db)` (with `payment`), `countNotCompleted(app_id, db)`, and `updateStatusGuarded(m_id, from, to, db)`. |
| [src/repositories/payments.js](../../src/repositories/payments.js) | Added (minimal) | `create({ milestone_id, fee_percent }, db)` and `findByMilestoneIds(milestoneIds, db)`. Phase 5 extends this file. |

### 3. Policies (`src/policies/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/contracts.js](../../src/policies/contracts.js) | Added | `relationToContract` (`ACTORS.ADMIN` / `CLIENT` / `PROVIDER` / `NONE`), `canViewContract`, `contractScopeFor`, `milestonePermissions` (`allowedStatuses` only while contract is `ACTIVE`; `canUploadPayment` only for client on `UNPAID`/`REJECTED` payments), and `contractPermissions` (`canChangeStatus` for admin on `ACTIVE`, `canChat` for client/provider, `canReview: false` until Phase 6). |

### 4. Validations (`src/validations/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/validations/contractValidator.js](../../src/validations/contractValidator.js) | Added | `contractIdParams`, `milestoneParams`, `listContractsQuery` (`paginationQuery` + optional `ContractStatus`), `contractStatusSchema`, and `milestoneStatusSchema`. |

### 5. Services (`src/services/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/contracts.js](../../src/services/contracts.js) | Added | `listContracts` (scope wins, computes `progress: { completed, total }`, returns `counterpart` for client/provider and `client`+`provider` for admin), `getContract` (shared §8.2 response, `payment: null` unless milestone is `COMPLETED`, Decimal-computed `fee_amount`/`total_amount`), `changeContractStatus` (admin dispute-resolution override to `TERMINATED` only — `COMPLETED` is system-only — guarded update, `POST_STATUS` notifications to both parties), and `changeMilestoneStatus` (client/provider only — admins blocked with 403 — verifies contract visibility, milestone ownership, `ACTIVE` contract, transition actor, guarded update, and transactional `MILESTONE_EFFECTS`). |
| [src/services/providers.js](../../src/services/providers.js) | Modified | `getProvider` now checks `contractRepo.existsBetween(viewer.u_id, providerId)` for client viewers and passes `{ hasContract }` to `canSeeContact`. |

**Milestone side effects (inside the same status transaction):**

| → Status | Effects |
|---|---|
| `IN_PROGRESS` | Notifies client (`MILESTONE_STATUS`, attached to milestone). |
| `SUBMITTED` | Notifies client to confirm (`MILESTONE_STATUS`, attached to milestone). |
| `REJECTED` | Notifies provider with optional `reason` (`MILESTONE_STATUS`, attached to milestone). |
| `COMPLETED` | Creates `Payment` (`UNPAID`, `fee_percent = PLATFORM_FEE_PERCENT`), notifies provider (`MILESTONE_STATUS`) and client (`PAYMENT_STATUS` with total due and link `/contracts/:id`, attached to payment). When `countNotCompleted(app_id) === 0`, auto-completes the contract (`ACTORS.SYSTEM`), notifies both parties (client can now review), and calls `completePostIfDone` to auto-complete an `IN_PROGRESS` post if all its contracts are `COMPLETED`. |

### 6. Controllers, Routes & App Mounting

| File | Action | Purpose |
|---|---|---|
| [src/controllers/contracts.js](../../src/controllers/contracts.js) | Added | Thin handlers: `listContracts`, `getContract`, `changeContractStatus`, `changeMilestoneStatus`. |
| [src/routes/contracts.js](../../src/routes/contracts.js) | Added | Mounted at `/api/v1/contracts` (`router.use(verifyAuth)`): `GET /`, `GET /:contractId`, `PATCH /:contractId/status` (`requireAdminRole()`), and `PATCH /:contractId/milestones/:milestoneId/status`. |
| [src/app.js](../../src/app.js) | Modified | Mounts `contractRouter` at `/api/v1/contracts`. |

### 7. OpenAPI / Swagger (`docs/yaml/`)

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/contracts.yaml](../../docs/yaml/contracts.yaml) | Added | Tag **Contracts**, 4 operations, `ContractIdPath`/`MilestoneIdPath`, and schemas `ContractStatus`, `PaymentStatus`, `Counterpart`, `ContractProgress`, `ContractListItem`, `PaymentSummary`, `MilestonePermissions`, `MilestoneView`, `ContractPermissions`, `ContractDetails`, `ContractStatusRequest`, `MilestoneStatusRequest`, and response envelopes. Reuses `MilestoneStatus` from `applications.yaml` and documents all `409` cases. |

### 8. Tests (`tests/`)

| File | Scope | What it verifies |
|---|---|---|
| [tests/unit/contractValidator.test.js](../../tests/unit/contractValidator.test.js) | Unit | UUID params, `listContractsQuery` defaults/enum, `contractStatusSchema`, and `milestoneStatusSchema` (including reason length). |
| [tests/unit/contractsPolicy.test.js](../../tests/unit/contractsPolicy.test.js) | Unit | `relationToContract`, `canViewContract`, `contractScopeFor`, `milestonePermissions` (including terminated/completed contracts and `canUploadPayment` matrix), and `contractPermissions`. |
| [tests/unit/contractsService.test.js](../../tests/unit/contractsService.test.js) | Unit | Scoped listing with progress, §8.2 contract details (`payment: null` vs computed totals, admin `client`+`provider`, 404 for non-participants), admin terminate/complete + `completePostIfDone`, milestone actor 403s, foreign milestone 404, non-active contract 409, transactional payment creation with `PLATFORM_FEE_PERCENT`, last-milestone contract+post auto-completion (and staying `IN_PROGRESS` when another contract is still `ACTIVE`), and guarded update count 0 → 409. |
| [tests/unit/contractsRoutes.test.js](../../tests/unit/contractsRoutes.test.js) | Unit | 401 on all 4 endpoints, 400 validation, 403 for non-admins on contract status, active moderator allowed to terminate, milestone status delegation. |
| [tests/unit/providersService.test.js](../../tests/unit/providersService.test.js) | Modified | Client with a shared contract sees contact info; client without one does not; admin/self skips `existsBetween`. |
| [tests/unit/utils.test.js](../../tests/unit/utils.test.js) | Modified | `feeAmount`, `totalAmount`, `formatMoney` including `4000 × 10%` and `333.33 × 7.5%` rounding. |
| [tests/unit/swagger.test.js](../../tests/unit/swagger.test.js) | Modified | Asserts all 4 new contract/milestone OpenAPI paths. |
| [tests/integration/delivery.integration.test.js](../../tests/integration/delivery.integration.test.js) | Integration | End-to-end PostgreSQL flow seeded through Phase 3 APIs: contact visibility before/after contract, Ms1 `IN_PROGRESS → SUBMITTED → REJECTED → SUBMITTED → COMPLETED` creating one `UNPAID` payment (`fee_percent = 10`), `GET /contracts/:id` totals & `canUploadPayment`, Ms2 completion auto-completing contract and post, unrelated provider 404, and moderator termination blocking further milestone changes with 409. |
