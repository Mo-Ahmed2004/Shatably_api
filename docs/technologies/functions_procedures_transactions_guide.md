# PostgreSQL Functions vs. Stored Procedures vs. Transactions Guide

This guide explains the exact differences between **PostgreSQL Functions**, **Stored Procedures**, and **Database Transactions**, when to use each one in **Shatably**, and how they work together inside **Prisma 7 + PostgreSQL 16**.

---

## 1. Quick Comparison

| Dimension | PostgreSQL Function (`CREATE FUNCTION`) | Stored Procedure (`CREATE PROCEDURE`) | Database Transaction (`BEGIN ... COMMIT / ROLLBACK`) |
| :--- | :--- | :--- | :--- |
| **What it is** | A reusable routine stored in PostgreSQL that **computes and returns a value or table** | A reusable routine stored in PostgreSQL that **performs actions / writes** (or returns 1 row via `INOUT`) | An **all-or-nothing execution boundary** (ACID) wrapping one or more SQL statements |
| **How it is called in SQL** | `SELECT * FROM fn_name(...)` | `CALL proc_name(...)` | `BEGIN; ...; COMMIT;` (or `ROLLBACK;`) |
| **How it is called in Prisma** | `db.$queryRaw\`SELECT * FROM ...\`` | `db.$queryRaw\`CALL ...\`` (with `INOUT`) or `db.$executeRaw\`CALL ...\`` (no output) | `prisma.$transaction(...)` / `runInTransaction(async (tx) => ...)` |
| **Can return multiple rows (a table)?** | **Yes** (`RETURNS TABLE (...)` / `SETOF`) | **No** (at most 1 scalar row via `INOUT` parameters) | Returns whatever the JS callback or batch array resolves to |
| **Can run inside another query (`SELECT`, `JOIN`, `WHERE`)?** | **Yes** | **No** (`CALL` is a standalone statement) | N/A |
| **Can run `COMMIT` / `ROLLBACK` inside?** | **No** | **Only** when invoked at top level (never inside an outer `BEGIN` / `prisma.$transaction`) | It *is* the transaction boundary |
| **Primary goal in Shatably** | Multi-row grouped & sortable analytical reports (`get_monthly_revenue`, `get_trade_report`, `get_provider_performance_report`) | Single-row summary calculations (`get_financial_summary`) and encapsulated write actions (`mark_notification_read`, `review_provider_docs`, `update_provider_avg_rating`) | Keeping multi-table writes and status side effects atomic (`applications`, `contracts`, `reviews`, `payments`, `providers`, `auth`, `chats`, `users`) |

---

## 2. Deep Dive: Each Concept

### 2.1 PostgreSQL Functions (`CREATE FUNCTION`)
A **Function** is designed to **compute and return data** — especially **multi-row tables** (`RETURNS TABLE (...)`).

- In PostgreSQL, **procedures cannot return a result set of rows**. Whenever a query needs to join several tables, run `GROUP BY` / `ORDER BY`, and return a table of rows to the API, it **must** be a `FUNCTION`.
- Read-only analytical functions are marked `STABLE` (telling PostgreSQL they do not modify the database and return consistent results within a single statement).

**Example from Shatably (`get_trade_report`):**
```sql
CREATE OR REPLACE FUNCTION get_trade_report(
  p_from timestamp DEFAULT NULL,
  p_to timestamp DEFAULT NULL,
  p_sort_by text DEFAULT 'total_posts',
  p_order text DEFAULT 'desc'
)
RETURNS TABLE (
  trade text,
  total_posts integer,
  total_applications integer,
  total_contracts integer,
  min_budget numeric,
  max_budget numeric,
  avg_bid numeric
)
LANGUAGE sql STABLE
AS $$
  ...
$$;
```

**Called safely from the repository (`src/repositories/stats.js`):**
```js
export const tradeReport = ({ from = null, to = null, sortBy = 'total_posts', order = 'desc' }) =>
  prisma.$queryRaw`SELECT * FROM get_trade_report(${from}::timestamp, ${to}::timestamp, ${sortBy}::text, ${order}::text)`;
```

---

### 2.2 Stored Procedures (`CREATE PROCEDURE`)
A **Stored Procedure** is designed to **execute an action** (such as an `UPDATE` with concurrency guards) or return **a single summary row** via `INOUT` parameters.

- Called with `CALL procedure_name(...)`.
- When it has `INOUT` parameters (e.g., `updated_count` or summary totals), call it with `db.$queryRaw\`CALL ...\`` — PostgreSQL returns a single-element array containing those `INOUT` values.
- When it has only `IN` parameters (no output), call it with `db.$executeRaw\`CALL ...\``.

**Example from Shatably (`mark_notification_read`):**
```sql
CREATE OR REPLACE PROCEDURE mark_notification_read(
  IN p_notification_id uuid,
  IN p_recipient_id uuid,
  INOUT updated_count integer DEFAULT 0
)
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE notifications
  SET status = 'READ'::"NotificationStatus"
  WHERE notification_id = p_notification_id
    AND recipient_id = p_recipient_id;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
END;
$$;
```

**Called safely from the repository (`src/repositories/notifications.js`):**
```js
export const markRead = async (notification_id, recipient_id, db = prisma) => {
  const [result] =
    await db.$queryRaw`CALL mark_notification_read(${notification_id}::uuid, ${recipient_id}::uuid)`;
  return result.updated_count;
};
```

---

### 2.3 Database Transactions (`prisma.$transaction` / `runInTransaction`)
A **Transaction** is **not** a stored routine — it is an **atomicity boundary** guaranteeing **all-or-nothing execution**:

- **Commit:** If every query inside the block succeeds, all changes become permanent together.
- **Rollback:** If *any* query or check throws an error, every earlier write inside that block is undone automatically.

In Shatably, we use **two forms** of Prisma transactions:

1. **Interactive transactions (`runInTransaction(async (tx) => ...)`):**
   - Defined in `src/repositories/transaction.js` so services never import `prisma` directly.
   - Used whenever step 2 depends on the result of step 1 (e.g., update a status with a concurrency guard → check `count === 0` → create a contract/payment/notification or recompute a provider's rating).
2. **Batch read transactions (`prisma.$transaction([findMany, count])`):**
   - Used in paginated list repositories (`users`, `posts`, `providers`, `applications`, `invitations`, `contracts`, `payments`, `reviews`, `notifications`) and `statsRepo.usersByRole` to run paired queries together cleanly.

---

## 3. How Procedures & Functions Interact with Transactions (`tx`)

A common question is: *"Can an interactive Prisma transaction (`tx`) call a PostgreSQL stored procedure?"*

**Yes.** Every repository function in Shatably accepts an optional `db = prisma` parameter:

```js
// Inside src/services/reviews.js
const review = await runInTransaction(async (tx) => {
  const created = await reviewRepo.create({ contract_id: contractId, rating, comment }, tx);
  await recomputeProviderRating(providerId, tx); // calls providerRepo.updateAvgRating(..., tx)
  await notify({ recipientId: providerId, ... }, tx);
  return created;
});
```

Inside `providerRepo.updateAvgRating(u_id, avg_rating, db = prisma)`:
```js
await db.$executeRaw`CALL update_provider_avg_rating(${u_id}::uuid, ${avg_rating}::numeric)`;
```

When `db` is `tx`:
1. The `CALL` executes on the **exact same database connection and transaction** as `reviewRepo.create` and `notify`.
2. If `notify` fails afterward, PostgreSQL rolls back **both** the review creation **and** the `avg_rating` update performed by the stored procedure.
3. **Golden Rule for PostgreSQL Procedures called inside `tx`:** Never place `COMMIT;` or `ROLLBACK;` inside a procedure that may be invoked from an interactive transaction — PostgreSQL forbids transaction control inside a sub-call of an active outer `BEGIN` block.

---

## 4. Shatably Architecture Rules for Routines & Transactions

1. **Migrations only:** Prisma's `schema.prisma` cannot define functions or procedures. Always create or update them inside a timestamped Prisma migration (`prisma/migrations/<timestamp>_<name>/migration.sql`) using `CREATE OR REPLACE` so `npm run prisma:deploy` applies them automatically in local, CI, and production databases.
2. **Repository layer only:** Services, controllers, policies, and routes must **never** import `prisma` or execute raw SQL. Only `src/repositories/` may call `$queryRaw` / `$executeRaw`, and services orchestrate transactions exclusively through `runInTransaction` (`src/repositories/transaction.js`).
3. **Parameterized tagged templates only:** Always use `` db.$queryRaw`... ${param}::type` `` (never string concatenation or `$queryRawUnsafe`) so every input is bound as a SQL parameter, preventing SQL injection.
4. **Keep `db = prisma` on every write helper:** Any repository function that may participate in a multi-step flow must accept `db = prisma` so it works both standalone and inside `runInTransaction(async (tx) => ...)`.
