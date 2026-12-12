# Phase 8 — Admin (Admins, Stats & Reports)

| | |
|---|---|
| **Depends on** | All previous phases (stats read every table) |
| **Unlocks** | The super admin dashboard |
| **Main plan** | [§3 Roles](../features_implementation_plan.md#3-roles--permission-model) · [§7.11 Admin-only](../features_implementation_plan.md#711-admin-only-admin) · [§15 Business rules](../features_implementation_plan.md#15-business-rules) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) |

Most admin features **already exist** by now: the dashboard tabs (Posts, Payments, Reviews, Docs, Users) reuse the shared endpoints from Phases 1–6 (main plan §7.11 table). "Modify any status" is the `admin` actor in `TRANSITIONS`. This phase only adds what exists **for admins alone**.

---

## 1. Scope

All routes are **super admin only** (`requireAdminRole(ADMIN_ROLES.SUPER_ADMIN)`).

| Method & Path | Summary |
|---|---|
| `GET /admin/admins` | List admins with roles and account status |
| `POST /admin/admins` | Create an admin account (`User` + `Admin { role }`) |
| `PATCH /admin/admins/:adminId/role` | Change an admin's role |
| `GET /admin/stats` | Dashboard counts for `?from&to` |
| `GET /admin/reports/:type` | `users \| posts \| contracts \| payments` as JSON or CSV |

### Business rules applied here

- **Rule 4:** only super admins manage admins. Moderators cannot change other admins' status (already enforced in Phase 1 `assertCanChangeUserStatus`) and cannot reach any `/admin` route.
- The last active super admin can't be demoted (409), same idea as the Phase 1 "last super admin can't be deactivated" check. **Reuse** `userRepo.countActiveSuperAdmins`.
- Admin accounts are never created through sign-up (main plan §3). The first super admin comes from the Phase 0 seed.

---

## 2. Discovery & Reuse

| Need | Reuse |
|---|---|
| Duplicate email/phone, hashing + user data | `assertUserIsNew`, `buildUserData` from `services/accounts.js` (Phase 0) |
| Validation of the new admin's fields | `userProfileFields` + `passwordField` from `common.js` (same rules as sign-up) |
| Last super admin count | `userRepo.countActiveSuperAdmins` (Phase 1) |
| Admin lookup | Extend `repositories/admins.js` / `services/admins.js` (Phase 0) |
| Fee maths | `utils/money.js` (`feeAmount`) |
| List data for reports | **Reuse** the list repositories with large pages where the shape fits (`userRepo.list`, `postRepo.list`, `contractRepo.list`, `paymentRepo.list`) by adding optional `from`/`to` filters. Don't write a second query per entity. |

---

## 3. Schema

No change (Phase 0 added `users.created_at`, `contracts.created_at` and `AdminRole`; `job_posts.created_at` and `payments.created_at` already exist).

---

## 4. Repositories

### `repositories/admins.js` (extend)

```js
// Find / List
export const list = () => prisma.admin.findMany({
  select: { u_id: true, role: true, user: { select: { fname: true, lname: true, email: true, phone_num: true, status: true, created_at: true } } },
  orderBy: { user: { created_at: 'desc' } },
});
export const findById = (u_id, db = prisma) => db.admin.findUnique({ where: { u_id }, select: { u_id: true, role: true, user: { select: { status: true } } } });

// Create / Update
export const createAdminUser = ({ userData, role }, db = prisma) =>
  db.user.create({ data: { ...userData, admin: { create: { role } } }, select: { ...publicUserSelect, created_at: true, admin: { select: { role: true } } } });
export const updateRole = (u_id, role, db = prisma) => db.admin.update({ where: { u_id }, data: { role } });
```

### `repositories/stats.js` (new; all `count` / `groupBy` / `aggregate`, no raw SQL)

| Function | Prisma |
|---|---|
| `usersByStatus(range)` | `user.groupBy({ by: ['status'], where: { created_at: range }, _count: true })` |
| `usersByRole(range)` | Three `count`s (`admin/client/provider: { isNot: null }`) in `prisma.$transaction([...])` |
| `postsByStatus(range)` | `jobPost.groupBy({ by: ['status'], where: { created_at: range }, _count: true })` |
| `applicationsByStatus(range)` | `jobApplication.groupBy({ by: ['status'], where: { jobPost: { created_at: range } }, _count: true })` (`job_applications` has no timestamp; the post date is the period) |
| `contractsByStatus(range)` | `contract.groupBy({ by: ['status'], where: { created_at: range }, _count: true })` |
| `completedPaymentsWithAmounts(range)` | `payment.findMany({ where: { status: 'COMPLETED', created_at: range }, select: { fee_percent: true, milestone: { select: { amount: true } } } })` (the fee is computed per row in the service, since `fee_percent` can differ per payment) |
| `averagePublishedRating(range)` | `review.aggregate({ where: { status: 'PUBLISHED', created_at: range }, _avg: { rating: true }, _count: true })` |
| `pendingDocsCount()` | `provider.count({ where: { doc_status: 'PENDING' } })` (a current snapshot, not range-bound) |

`range` = `{ gte: from, lte: to }` with undefined keys dropped (build it once in a small helper inside the file).

### List repositories (extend for reports)

Add optional `createdFrom` / `createdTo` to `userRepo.list`, `postRepo.list`, `contractRepo.list` and `paymentRepo.list` (a single `created_at` range clause each).

---

## 5. Policy: `policies/admins.js`

| Function | Rule |
|---|---|
| `assertCanChangeAdminRole(viewer, target, { activeSuperAdmins })` | Target not an admin → 404 (`NotFoundError('Admin')`, handled in the service). Demoting `SUPER_ADMIN → MODERATOR` when `activeSuperAdmins === 1` and the target is active → 409 `'Cannot demote the last active super admin'`. Same role → 409 `'Admin already has role <ROLE>'`. |

Route-level `requireAdminRole(SUPER_ADMIN)` already guarantees the viewer is an active super admin, so the policy doesn't re-check that.

---

## 6. Services

### `services/admins.js` (extend; logger `module: 'admins'`)

| Function | Behaviour |
|---|---|
| `listAdmins()` | `{ items }` with `role` and `status`. |
| `createAdmin(viewer, body)` | `assertUserIsNew(body)` (409 messages reused). `createAdminUser({ userData: await buildUserData(body), role: body.role })`. Log `info` `{ createdBy: viewer.u_id, adminId, role }` `'Admin account created'` (never the password). Returns `{ admin }`. The new admin logs in with the given password (no email invitation in this phase). |
| `changeAdminRole(viewer, adminId, { role })` | `findById` (404). `countActiveSuperAdmins()`. `assertCanChangeAdminRole`. `updateRole`. Log `info` `{ changedBy, adminId, from, to }`. Takes effect immediately because `requireAdminRole` reads the role from the DB on every request (main plan §3.3). |

### `services/stats.js` (new; logger `module: 'stats'`)

| Function | Behaviour |
|---|---|
| `getStats({ from, to })` | Run all `stats.js` queries with `Promise.all`. Shape: `{ period: { from, to }, users: { byRole, byStatus }, posts: { byStatus }, applications: { byStatus, acceptanceRate }, contracts: { byStatus }, payments: { completedCount, totalPlatformFees }, reviews: { averageRating, count }, docs: { pending } }`. `acceptanceRate = ACCEPTED / (ACCEPTED + REJECTED)`, or `null` when the denominator is 0. `totalPlatformFees = Σ feeAmount(amount, fee_percent)` as a 2-decimal string (`Prisma.Decimal`). `groupBy` arrays are turned into objects with every enum key present (0 when missing), using the Prisma enums. |
| `getReport(type, { from, to })` | `type` → the matching list repo with `createdFrom/createdTo` and `limit: REPORT_MAX_ROWS` (add `REPORT_MAX_ROWS = 5000` to `constants.js`). Map each row to a **flat** object of report columns (defined once per type in a `REPORT_COLUMNS` map in this service). Returns `{ columns, rows }`. More than `REPORT_MAX_ROWS` rows → 400 `'Report too large: narrow the date range'`. |

### `utils/csv.js` (new)

`toCsv(columns, rows)`: header + rows, RFC 4180 quoting (quote fields containing `,`, `"` or a newline; double inner quotes). Pure and unit-tested. CSV is an output format (an HTTP concern), so it's used by the controller.

---

## 7. Validation: `validations/adminValidator.js`

```js
// Params & queries
export const adminIdParams = uuidParams('adminId');
const dateRange = z.object({ from: dateField('from').optional(), to: dateField('to').optional() })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ['to'], message: 'to must be on or after from' });
export const statsQuery = dateRange;
export const reportParams = z.object({ type: z.enum(['users', 'posts', 'contracts', 'payments'], { error: 'type must be one of: users, posts, contracts, payments' }) });
export const reportQuery = dateRange.safeExtend({ format: z.enum(['json', 'csv']).default('json') });

// Body
export const createAdminSchema = z.object({
  ...userProfileFields,
  password: passwordField,
  role: z.enum(Object.values(AdminRole), { error: 'role must be SUPER_ADMIN or MODERATOR' }),
});
export const changeAdminRoleSchema = z.object({ role: z.enum(Object.values(AdminRole)) });
```

`dateRange` uses `.refine`, so extend it with `.safeExtend` (available in the installed Zod 4.x). Plain `.extend` throws on refined schemas.

---

## 8. Controller: `controllers/admin.js`

| Handler | Response |
|---|---|
| `listAdmins` | `200 { status, data: { items } }` |
| `createAdmin` | `201 { status, data: { admin } }` |
| `changeAdminRole` | `200 { status, data: { admin } }` |
| `getStats` | `200 { status, data: stats }` |
| `getReport` | `format=json` → `200 { status, data: { columns, rows } }`. `format=csv` → `res.type('text/csv')`, `Content-Disposition: attachment; filename="<type>-report-<from>-<to>.csv"`, `res.send(toCsv(columns, rows))`. |

---

## 9. Routes: `routes/admin.js` (mount `/api/v1/admin`)

`router.use(verifyAuth, requireAdminRole(ADMIN_ROLES.SUPER_ADMIN))`.

| Route | Chain | `@access` |
|---|---|---|
| `GET /admins` | — | Private (Admin - Super Admin) |
| `POST /admins` | `validate({ body: createAdminSchema })` | Private (Admin - Super Admin) |
| `PATCH /admins/:adminId/role` | `validate({ params: adminIdParams, body: changeAdminRoleSchema })` | Private (Admin - Super Admin) |
| `GET /stats` | `validate({ query: statsQuery })` | Private (Admin - Super Admin) |
| `GET /reports/:type` | `validate({ params: reportParams, query: reportQuery })` | Private (Admin - Super Admin) |

---

## 10. Tests

### Unit

| File | Must cover |
|---|---|
| `adminValidator.test.js` | `to < from` → 400; bad report type message; `format` default json; `createAdminSchema` reuses the sign-up messages (bad email/phone/password). |
| `adminsPolicy.test.js` | Last-super-admin demotion → 409; same role → 409; demotion allowed when 2 active super admins exist. |
| `adminsService.test.js` | Duplicate email → 409 (via `assertUserIsNew`); create hashes the password (the mock never receives plaintext); role change logs and updates. |
| `statsService.test.js` | Missing enum keys filled with 0; `acceptanceRate` null on 0/0; platform fees summed with per-row `fee_percent` (e.g. 10% of 4000 + 7.5% of 1000 = 475.00); report row cap → 400. |
| `utils.test.js` (extend) | `toCsv` quoting: commas, quotes, newlines, `null` → empty. |
| `adminRoutes.test.js` | **Moderator → 403 on all 5 routes**; client/provider → 403; no cookie → 401; CSV response has the `text/csv` content type and the attachment header. |
| `swagger.test.js` | Add the 5 paths. |

### Integration: `admin.integration.test.js`

1. Seeded super admin creates a moderator → the moderator can log in, `GET /auth/me` shows `admin_role: MODERATOR`; the moderator gets 403 on `/admin/stats` and 200 on `GET /users` (shared tab).
2. Super admin promotes the moderator to SUPER_ADMIN, then demotes the original → allowed (2 existed). Demoting the last remaining one → 409.
3. After running the hiring → delivery → payment flow (helpers from earlier integration files), `GET /admin/stats` returns `contracts.byStatus.COMPLETED ≥ 1` and `payments.totalPlatformFees` = the expected fee.
4. `GET /admin/reports/payments?format=csv` → CSV with a header row and one line per payment.

---

## 11. Swagger: `docs/yaml/admin.yaml`

Tag **Admin**. The tag description says super admin only, and moderators manage everything else through the shared endpoints. Schemas: `AdminAccount`, `CreateAdminRequest`, `ChangeAdminRoleRequest`, `StatsResponse` (every block above), `ReportResponse` (`columns[]`, `rows[]`). `GET /reports/{type}` documents both `application/json` and `text/csv` responses.

Finish with a doc-level check: each dashboard tab in main plan §7.11 maps to documented paths in the module YAMLs.

---

## 12. Definition of Done

- [ ] `/admin` contains only admin-exclusive features; every tab reuses the shared endpoints.
- [ ] Admin creation reuses the sign-up rules and helpers (no duplicated validation or hashing).
- [ ] The last active super admin can be neither deactivated (Phase 1) nor demoted (this phase).
- [ ] Stats use `count` / `groupBy` / `aggregate` only, with fees summed in `Prisma.Decimal`.
- [ ] Unit, integration and Swagger tests green; `admin.yaml` matches.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
