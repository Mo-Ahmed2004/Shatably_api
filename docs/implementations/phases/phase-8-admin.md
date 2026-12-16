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
| `GET /admin/stats` | Dashboard counts and financial stats for `?from&to` |
| `GET /admin/reports/:type` | `users \| posts \| contracts \| payments` as JSON or CSV |

### Business rules applied here

- **Rule 4:** only super admins manage admins. Moderators cannot change other admins' status (already enforced in Phase 1 `assertCanChangeUserStatus`) and cannot reach any `/admin` route.
- The last active super admin can't be demoted (409), same idea as the Phase 1 "last super admin can't be deactivated" check. **Reuse** `userRepo.countActiveSuperAdmins`.
- Admin accounts are never created through sign-up (main plan §3). The first super admin comes from the Phase 0 seed.

### Financial definitions

The client pays the platform the milestone amount plus the fee, and the platform passes the milestone amount on to the provider. So for each payment:

| Term | Meaning |
|---|---|
| **Collected** | `amount + fee`: everything the client paid |
| **Provider payout** | `amount`: the part owed to the provider |
| **Revenue** | `fee = amount × fee_percent / 100`, rounded to 2 decimals per payment (same as `feeAmount`): the part the platform keeps. The app doesn't track platform costs, so revenue and profit are the same number; return it once, as `revenue`. |

- Only `COMPLETED` payments count as money received. A payment an admin later rejects drops out of the stats.
- A completed payment belongs to the month of its `paid_at` (UTC): when the admin verified it, not when the client confirmed the milestone.
- A payment that isn't completed has no `paid_at`, so outstanding revenue uses `created_at` (when the milestone was confirmed and the payment became due).
- Payments verified before this phase have no `paid_at` either, so they fall back to `created_at`. Don't fill the column with guessed dates.

### Who can see the financial stats

Only an **active super admin**. `finance` is returned by `GET /admin/stats` and nowhere else, and `GET /admin/reports/:type` has the same guard. `requireAdminRole` reads the role from the database on every request, so a demoted or suspended super admin loses access immediately. Moderators, clients and providers get 403 before any stats query runs.

---

## 2. Discovery & Reuse

| Need | Reuse |
|---|---|
| Duplicate email/phone, hashing + user data | `assertUserIsNew`, `buildUserData` from `services/accounts.js` (Phase 0) |
| Validation of the new admin's fields | `userProfileFields` + `passwordField` from `common.js` (same rules as sign-up) |
| Last super admin count | `userRepo.countActiveSuperAdmins` (Phase 1) |
| Admin lookup | Extend `repositories/admins.js` / `services/admins.js` (Phase 0) |
| Money formatting | `utils/money.js` (`formatMoney`). The fee maths runs in the database (§3) and must give the same result as `feeAmount`. |
| List data for reports | **Reuse** the list repositories with large pages where the shape fits (`userRepo.list`, `postRepo.list`, `contractRepo.list`, `paymentRepo.list`) by adding optional `from`/`to` filters. Don't write a second query per entity. |

---

## 3. Schema & stored procedures

One new column, `payments.paid_at` (every other timestamp the stats need already exists):

```prisma
model Payment {
  // ...existing fields unchanged
  paid_at DateTime? // when an admin verified the payment; null unless status is COMPLETED
}
```

### Setting `paid_at` (small change to Phase 5)

`reviewPayment` is the only place a payment becomes `COMPLETED` or stops being `COMPLETED`, so it is the only writer:

| File | Change |
|---|---|
| `services/payments.js` → `reviewPayment` | Next to `approvedByAdminId`: `const paidAt = status === PaymentStatus.COMPLETED ? new Date() : null;` and pass `paid_at: paidAt` to `reviewGuarded`. The `null` clears the date when an admin corrects `COMPLETED → REJECTED`. |
| `repositories/payments.js` → `reviewGuarded` | Accept `paid_at` and write it in the same guarded `updateMany`. |
| `docs/yaml/payments.yaml` | In the status route's description: `COMPLETED` sets `paid_at`, `COMPLETED → REJECTED` clears it. |

The payment responses don't change. Deploy the migration before the code, because the new code writes to the column.

### Stored procedures

The course requires stored procedures, so the financial stats are calculated in the database:

| Routine | Type | Returns |
|---|---|---|
| `get_financial_summary(from, to)` | `PROCEDURE` | One row with the totals and averages, through its `INOUT` parameters |
| `get_monthly_revenue(from, to)` | `FUNCTION` | One row per month. PostgreSQL procedures can't return a set of rows, so this one has to be a function. |

`schema.prisma` can't describe them. After adding `paid_at` to the schema, create the migration without applying it. Prisma generates the `ALTER TABLE`; add the rest by hand, then apply it with `npm run prisma:migrate`:

```bash
npx prisma migrate dev --create-only --name financial_stats
```

```sql
-- AlterTable
ALTER TABLE "payments" ADD COLUMN "paid_at" TIMESTAMP(3);

-- Both routines place a payment in time by COALESCE(paid_at, created_at): the date it was verified or,
-- when there is none (not paid yet, or verified before this migration), the date the milestone was confirmed.

-- Month-by-month revenue. A function, because it returns many rows.
CREATE OR REPLACE FUNCTION get_monthly_revenue(p_from timestamp, p_to timestamp)
RETURNS TABLE (month text, completed_payments integer, collected numeric, revenue numeric)
LANGUAGE sql STABLE
AS $$
  WITH paid AS (
    SELECT date_trunc('month', COALESCE(p.paid_at, p.created_at)) AS paid_month,
           m.amount,
           round(m.amount * p.fee_percent / 100, 2) AS fee
    FROM payments p
    JOIN milestones m ON m.m_id = p.milestone_id
    WHERE p.status = 'COMPLETED'
      AND (p_from IS NULL OR COALESCE(p.paid_at, p.created_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(p.paid_at, p.created_at) <= p_to)
  ),
  months AS (
    SELECT generate_series(
      date_trunc('month', COALESCE(p_from, (SELECT min(paid_month) FROM paid))),
      date_trunc('month', LEAST(p_to, now() AT TIME ZONE 'UTC')),
      interval '1 month'
    ) AS month_start
  )
  SELECT to_char(months.month_start, 'YYYY-MM'),
         count(paid.paid_month)::integer,
         COALESCE(sum(paid.amount + paid.fee), 0),
         COALESCE(sum(paid.fee), 0)
  FROM months
  LEFT JOIN paid ON paid.paid_month = months.month_start
  GROUP BY months.month_start
  ORDER BY months.month_start;
$$;

-- Totals and averages. A procedure, because it returns a single row (its INOUT parameters).
CREATE OR REPLACE PROCEDURE get_financial_summary(
  IN p_from timestamp,
  IN p_to timestamp,
  INOUT total_collected numeric DEFAULT NULL,
  INOUT total_provider_payouts numeric DEFAULT NULL,
  INOUT total_revenue numeric DEFAULT NULL,
  INOUT outstanding_revenue numeric DEFAULT NULL,
  INOUT avg_revenue_per_milestone numeric DEFAULT NULL,
  INOUT avg_revenue_per_contract numeric DEFAULT NULL,
  INOUT avg_revenue_per_month numeric DEFAULT NULL,
  INOUT avg_contract_value numeric DEFAULT NULL
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_milestones integer;
  v_contracts integer;
  v_months integer;
BEGIN
  SELECT COALESCE(sum(x.amount) FILTER (WHERE x.status = 'COMPLETED'), 0),
         COALESCE(sum(x.fee) FILTER (WHERE x.status = 'COMPLETED'), 0),
         COALESCE(sum(x.fee) FILTER (WHERE x.status <> 'COMPLETED'), 0),
         count(*) FILTER (WHERE x.status = 'COMPLETED'),
         count(DISTINCT x.app_id) FILTER (WHERE x.status = 'COMPLETED')
  INTO total_provider_payouts, total_revenue, outstanding_revenue, v_milestones, v_contracts
  FROM (
    SELECT p.status, m.app_id, m.amount, round(m.amount * p.fee_percent / 100, 2) AS fee
    FROM payments p
    JOIN milestones m ON m.m_id = p.milestone_id
    WHERE (p_from IS NULL OR COALESCE(p.paid_at, p.created_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(p.paid_at, p.created_at) <= p_to)
  ) x;

  SELECT count(*) INTO v_months FROM get_monthly_revenue(p_from, p_to);

  SELECT round(avg(a.bid), 2) INTO avg_contract_value
  FROM contracts c
  JOIN job_applications a ON a.app_id = c.app_id
  WHERE (p_from IS NULL OR c.created_at >= p_from)
    AND (p_to IS NULL OR c.created_at <= p_to);

  total_collected := total_provider_payouts + total_revenue;

  -- NULLIF: an average with nothing to divide by is NULL instead of a division error
  avg_revenue_per_milestone := round(total_revenue / NULLIF(v_milestones, 0), 2);
  avg_revenue_per_contract := round(total_revenue / NULLIF(v_contracts, 0), 2);
  avg_revenue_per_month := round(total_revenue / NULLIF(v_months, 0), 2);
END;
$$;
```

A `NULL` date means "no limit on this side". Never edit this migration after it has been applied; to change a routine, add a new migration with `CREATE OR REPLACE`.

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

### `repositories/stats.js` (new; `count` / `groupBy` / `aggregate`, plus the two stored routines)

| Function | Prisma |
|---|---|
| `usersByStatus(range)` | `user.groupBy({ by: ['status'], where: { created_at: range }, _count: true })` |
| `usersByRole(range)` | Three `count`s (`admin/client/provider: { isNot: null }`) in `prisma.$transaction([...])` |
| `postsByStatus(range)` | `jobPost.groupBy({ by: ['status'], where: { created_at: range }, _count: true })` |
| `applicationsByStatus(range)` | `jobApplication.groupBy({ by: ['status'], where: { jobPost: { created_at: range } }, _count: true })` (`job_applications` has no timestamp; the post date is the period) |
| `contractsByStatus(range)` | `contract.groupBy({ by: ['status'], where: { created_at: range }, _count: true })` |
| `paymentsByStatus(range)` | `payment.groupBy({ by: ['status'], where: { created_at: range }, _count: true })`. This counts payments by when they became due, so `byStatus.COMPLETED` can differ from the number of payments **paid** in the same period. |
| `financialSummary({ from, to })` | Calls `get_financial_summary` and returns its single row (below) |
| `monthlyRevenue({ from, to })` | Calls `get_monthly_revenue` (below) |
| `averagePublishedRating(range)` | `review.aggregate({ where: { status: 'PUBLISHED', created_at: range }, _avg: { rating: true }, _count: true })` |
| `pendingDocsCount()` | `provider.count({ where: { doc_status: 'PENDING' } })` (a current snapshot, not range-bound) |

`range` = `{ gte: from, lte: to }` with undefined keys dropped (build it once in a small helper inside the file).

```js
// Stored routines. Always the tagged template, so the dates are sent as parameters and never as SQL text
export const financialSummary = async ({ from = null, to = null }) => {
  const [summary] = await prisma.$queryRaw`CALL get_financial_summary(${from}::timestamp, ${to}::timestamp)`;
  return summary;
};
export const monthlyRevenue = ({ from = null, to = null }) =>
  prisma.$queryRaw`SELECT * FROM get_monthly_revenue(${from}::timestamp, ${to}::timestamp)`;
```

Money columns come back as `Prisma.Decimal`.

### List repositories (extend for reports)

Add optional `createdFrom` / `createdTo` to `userRepo.list`, `postRepo.list`, `contractRepo.list` and `paymentRepo.list` (a single `created_at` range clause each). The payments report also includes a `paid_at` column, so it can be matched with the monthly revenue.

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
| `getStats({ from, to })` | Run all `stats.js` queries with `Promise.all`. Shape: `{ period: { from, to }, users: { byRole, byStatus }, posts: { byStatus }, applications: { byStatus, acceptanceRate }, contracts: { byStatus }, payments: { byStatus }, finance, reviews: { averageRating, count }, docs: { pending } }`. `acceptanceRate = ACCEPTED / (ACCEPTED + REJECTED)`, or `null` when the denominator is 0. `finance` comes from `formatFinance` (below). `groupBy` arrays are turned into objects with every enum key present (0 when missing), using the Prisma enums. |
| `getReport(type, { from, to })` | `type` → the matching list repo with `createdFrom/createdTo` and `limit: REPORT_MAX_ROWS` (add `REPORT_MAX_ROWS = 5000` to `constants.js`). Map each row to a **flat** object of report columns (defined once per type in a `REPORT_COLUMNS` map in this service). Returns `{ columns, rows }`. More than `REPORT_MAX_ROWS` rows → 400 `'Report too large: narrow the date range'`. |

#### `finance` block: `formatFinance(summary, monthly)`

The service does no maths here: it renames the columns to the fields below and formats money with `formatMoney`. Totals are `"0.00"` when there is nothing to sum; averages are `null` when there is nothing to divide by (keep the `null`, don't pass it to `formatMoney`).

| Field | Meaning |
|---|---|
| `totalCollected` | Everything clients paid |
| `totalProviderPayouts` | The part owed to providers |
| `totalRevenue` | The part the platform keeps (= total profit) |
| `outstandingRevenue` | Fees on payments that aren't `COMPLETED` yet (`UNPAID`, `PENDING_VERIFICATION`, `REJECTED`) |
| `averageRevenuePerMilestone` | `totalRevenue` ÷ completed payments (one payment per milestone) |
| `averageRevenuePerContract` | `totalRevenue` ÷ distinct contracts with at least one completed payment |
| `averageRevenuePerMonth` | `totalRevenue` ÷ number of entries in `monthly`, so months with no revenue count too |
| `averageContractValue` | Average agreed price of the contracts created in the period |
| `monthly` | `[{ month: "2026-12", completedPayments, collected, revenue }]` by `paid_at`, oldest first, with empty months filled with zeros |

`monthly` runs from the month of `from` (or of the first completed payment when `from` is missing) to the month of `to`, and never past the current month. It is `[]` when there is no `from` and no completed payment.

### `utils/csv.js` (new)

`toCsv(columns, rows)`: header + rows, RFC 4180 quoting (quote fields containing `,`, `"` or a newline; double inner quotes). Pure and unit-tested. CSV is an output format (an HTTP concern), so it's used by the controller.

---

## 7. Validation: `validations/adminValidator.js`

```js
// Params & queries
export const adminIdParams = uuidParams('adminId');
// `to` covers its whole day: without this, `to=2026-12-31` would leave out everything that happened on the 31st
const endOfDay = (date) => new Date(new Date(date).setUTCHours(23, 59, 59, 999));
const dateRange = z.object({ from: dateField('from').optional(), to: dateField('to').transform(endOfDay).optional() })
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
| `adminValidator.test.js` | `to < from` → 400; same-day `from` and `to` allowed; `to` becomes the end of its day; bad report type message; `format` default json; `createAdminSchema` reuses the sign-up messages (bad email/phone/password). |
| `adminsPolicy.test.js` | Last-super-admin demotion → 409; same role → 409; demotion allowed when 2 active super admins exist. |
| `adminsService.test.js` | Duplicate email → 409 (via `assertUserIsNew`); create hashes the password (the mock never receives plaintext); role change logs and updates. |
| `statsService.test.js` | Missing enum keys filled with 0; `acceptanceRate` null on 0/0; `finance` money formatted as 2-decimal strings and `null` averages kept as `null`; report row cap → 400. |
| `paymentsService.test.js` (extend) | Approving sends a `paid_at` date to `reviewGuarded`; rejecting and `COMPLETED → REJECTED` send `paid_at: null`. |
| `utils.test.js` (extend) | `toCsv` quoting: commas, quotes, newlines, `null` → empty. |
| `adminRoutes.test.js` | **Moderator → 403 on all 5 routes**, and the stats service is never called; client/provider → 403; no cookie → 401; CSV response has the `text/csv` content type and the attachment header. |
| `swagger.test.js` | Add the 5 paths. |

### Integration: `admin.integration.test.js`

1. Seeded super admin creates a moderator → the moderator can log in, `GET /auth/me` shows `admin_role: MODERATOR`; the moderator gets 403 on `/admin/stats` and 200 on `GET /users` (shared tab).
2. Super admin promotes the moderator to SUPER_ADMIN, then demotes the original → allowed (2 existed). Demoting the last remaining one → 409.
3. After running the hiring → delivery → payment flow (helpers from earlier integration files), `GET /admin/stats` returns `contracts.byStatus.COMPLETED ≥ 1` and `finance.totalRevenue` = the expected fee, and the current month's `finance.monthly` entry has the same revenue.
4. `GET /admin/reports/payments?format=csv` → CSV with a header row and one line per payment.
5. Stored routines, called through `repositories/stats.js`:
   - Nothing in the period → totals 0, averages `null`, no months.
   - 10% of 4000 + 7.5% of 1000 on one contract → revenue 475.00, 237.50 per milestone, 475.00 per contract.
   - Payments that aren't completed only change `outstanding_revenue`.
   - An empty month between two paid ones appears with zeros and counts in the monthly average.
   - A payment with `paid_at` `2026-11-30T23:59:59.999Z` counts in November.
   - A milestone confirmed in September and paid in October counts as October revenue. After `COMPLETED → REJECTED` it leaves October's revenue and counts as outstanding in September.
   - A completed payment without `paid_at` falls back to `created_at`.
   - Revenue equals the sum of `feeAmount` over the same payments.
6. Approving a payment through the API sets `paid_at`; correcting it to `REJECTED` clears it.
7. Moderator, client and provider each get 403 on `/admin/stats` and `/admin/reports/payments`. A super admin demoted to moderator gets 403 on the next request with the same cookie.

---

## 11. Swagger: `docs/yaml/admin.yaml`

Tag **Admin**. The tag description says super admin only, and moderators manage everything else through the shared endpoints. Schemas: `AdminAccount`, `CreateAdminRequest`, `ChangeAdminRoleRequest`, `StatsResponse` (every block above), `ReportResponse` (`columns[]`, `rows[]`). `GET /reports/{type}` documents both `application/json` and `text/csv` responses.

Finish with a doc-level check: each dashboard tab in main plan §7.11 maps to documented paths in the module YAMLs.

---

## 12. Definition of Done

- [ ] `/admin` contains only admin-exclusive features; every tab reuses the shared endpoints.
- [ ] Admin creation reuses the sign-up rules and helpers (no duplicated validation or hashing).
- [ ] The last active super admin can be neither deactivated (Phase 1) nor demoted (this phase).
- [ ] Counts use `count` / `groupBy` / `aggregate`. Financial stats come from the two stored routines, and `$queryRaw` is used only to call them.
- [ ] `paid_at` is set and cleared only in `reviewPayment`, and the Phase 5 tests are updated.
- [ ] Only an active super admin can reach the financial stats and reports (tested for every other role).
- [ ] Unit, integration and Swagger tests green; `admin.yaml` matches.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
