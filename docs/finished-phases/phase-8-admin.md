# Phase 8 — Admin: Admins, Stats & Reports (Implemented)

> **Source plan:** [docs/implementations/phases/phase-8-admin.md](../implementations/phases/phase-8-admin.md)  
> **Public endpoints added:** 5 under `/api/v1/admin`, for active super admins only. Everything moderators may do stays on the shared resource routers.

## Status & Verification Snapshot

- **Unit & Swagger tests:** `npm run test:unit`: **571/571 passed** with `TZ=UTC` (as in CI). In the Cairo time zone, 1 older test can fail shortly after midnight (`tests/unit/applicationValidator.test.js:66`, also noted in Phase 5).
- **Integration tests:** **32/32 passed** for all phases, on disposable local PostgreSQL 16 (CI's version, files in parallel as in CI) and 19 databases with every migration applied.
- **Swagger static build:** `npm run docs:build` passed with **61 documented paths**. All 564 `$ref` pointers in the merged spec resolve.
- **Rules sweep (§10.2):** no `prisma` import outside `src/repositories/`, no `console.*` in `src/`, no `try/catch` in the controller, and `@desc` / `@route` / `@access` on every route. Raw SQL is used only to call the two stored routines.
- **Schema:** one new column and two stored routines. **Run `npm run prisma:deploy` before starting this version of the code**: payment queries read the new column.

---

## Added & Modified Files

### 1. Schema & Migration

| File | Action | Purpose |
|---|---|---|
| [prisma/schema.prisma](../../prisma/schema.prisma) | Modified | `Payment.paid_at`: when an admin verified the payment; `null` unless it is `COMPLETED`. |
| [prisma/migrations/20261216120000_financial_stats/migration.sql](../../prisma/migrations/20261216120000_financial_stats/migration.sql) | Added | The column, the procedure `get_financial_summary` (totals and averages in one row) and the function `get_monthly_revenue` (one row per month; PostgreSQL procedures can't return a set of rows). To change a routine, add a new migration with `CREATE OR REPLACE`. |

### 2. Utilities (`src/utils/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/utils/csv.js](../../src/utils/csv.js) | Added | `toCsv(columns, rows)`: RFC 4180 text with a UTF-8 byte order mark. |
| [src/utils/dateRange.js](../../src/utils/dateRange.js) | Added | `createdBetween(from, to)`: the `created_at` part of a Prisma `where`, ready to spread. |
| [src/utils/constants.js](../../src/utils/constants.js) | Modified | Added `REPORT_TYPES`, `REPORT_FORMATS` and `REPORT_MAX_ROWS` (5000). |

### 3. Repositories (`src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/repositories/stats.js](../../src/repositories/stats.js) | Added | `usersByStatus`, `usersByRole`, `pendingDocsCount`, `postsByStatus`, `applicationsByStatus`, `contractsByStatus`, `paymentsByStatus`, `financialSummary`, `monthlyRevenue`, `averagePublishedRating`. |
| [src/repositories/admins.js](../../src/repositories/admins.js) | Modified | Added `findById`, `list`, `createAdminUser`, `updateRole`. |
| `users.js`, `posts.js`, `contracts.js`, `payments.js` | Modified | `list` accepts `createdFrom` / `createdTo`. The contract list also selects `bid`, for reports only (the API response is unchanged). |
| [src/repositories/payments.js](../../src/repositories/payments.js) | Modified | `reviewGuarded` also writes `paid_at`. |

### 4. Policies & Validations

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/admins.js](../../src/policies/admins.js) | Added | `assertCanChangeAdminRole`: 409 for the same role or for demoting the last active super admin. |
| [src/validations/adminValidator.js](../../src/validations/adminValidator.js) | Added | `adminIdParams`, `statsQuery`, `reportParams`, `reportQuery`, `createAdminSchema`, `changeAdminRoleSchema`. `to` covers its whole day (UTC). |

### 5. Services (`src/services/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/stats.js](../../src/services/stats.js) | Added | `getStats` (counts and the `finance` block) and `getReport` (flat rows; each export is logged with the admin's id). |
| [src/services/admins.js](../../src/services/admins.js) | Modified | Added `listAdmins`, `createAdmin`, `changeAdminRole`. |
| [src/services/payments.js](../../src/services/payments.js) | Modified | `reviewPayment` sets `paid_at` on approval and clears it on `COMPLETED → REJECTED`. It is the only writer. |
| [src/services/accounts.js](../../src/services/accounts.js) | Modified | Exports `displayName`, moved out of `contracts.js` and `chats.js`, which each had a copy. No behaviour change. |

### 6. Controllers, Routes & App Mounting

| File | Action | Purpose |
|---|---|---|
| [src/controllers/admin.js](../../src/controllers/admin.js) | Added | `listAdmins`, `createAdmin` (201), `changeAdminRole`, `getStats`, `getReport` (JSON or CSV download). |
| [src/routes/admin.js](../../src/routes/admin.js) | Added | `verifyAuth` + `requireAdminRole(SUPER_ADMIN)` on the whole router: `GET /admins`, `POST /admins`, `PATCH /admins/:adminId/role`, `GET /stats`, `GET /reports/:type`. |
| [src/app.js](../../src/app.js) | Modified | Mounts `/api/v1/admin`. |

### 7. OpenAPI / Swagger (`docs/yaml/`)

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/admin.yaml](../../docs/yaml/admin.yaml) | Added | Tag **Admin**, 5 operations and their schemas. |
| [docs/yaml/payments.yaml](../../docs/yaml/payments.yaml) | Modified | The status route documents `paid_at`. |

### 8. Tests (`tests/`)

| File | Scope | What it verifies |
|---|---|---|
| `adminValidator`, `adminsPolicy`, `adminsService`, `statsService`, `adminRoutes` | Unit (added) | Date rules, role rules, password hashing and logging, every report's columns, the row limit, and **401 / 403 on all 5 routes** for guests, clients, providers, moderators and inactive admins. |
| `paymentsService`, `utils`, `swagger` | Unit (modified) | `paid_at` on approval, rejection and correction; `toCsv` and `createdBetween`; the 5 new operations. |
| [tests/integration/admin.integration.test.js](../../tests/integration/admin.integration.test.js) | Integration (added) | Admin accounts and role changes, the full payment flow into stats and CSV, and both stored routines against known data. |

---

## Notes & Deviations from the Plan

- **CSV safety:** names and titles are typed by users, so text that Excel would run as a formula gets a leading `'`. Numbers and phone numbers such as `+201012345678` are left as they are.
- **`createAdminUser`** creates the `Admin` row with a nested `User` (the plan had it the other way round), so every admin endpoint returns the same shape.
- **`getReport` takes the viewer first**, to log who exported personal and financial data.
- **`assertCanChangeAdminRole(target, role, { activeSuperAdmins })`** takes the new role instead of the viewer, who is already checked by the route.
- **The "last active super admin" rule** is covered by unit tests, not by the integration file. The integration files run in parallel on one database, and other files create super admins too.
- **Known limitation:** if two super admins demote each other at the same instant, both checks can pass and leave none. The Phase 1 suspension check works the same way.
