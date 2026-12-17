# Database Stored Procedures, Functions & Transactions (Implemented Inventory)

> **Concept Guide:** [docs/technologies/functions_procedures_transactions_guide.md](../technologies/functions_procedures_transactions_guide.md)  
> **Transaction Helper:** [src/repositories/transaction.js](../../src/repositories/transaction.js)

This document catalogs **every PostgreSQL stored procedure, PostgreSQL stored function, and Prisma database transaction** implemented across the Shatably backend, along with its exact parameters, tables touched, caller location, and functionality.

---

## Summary Overview

| Category | Count | Complexity / Scope |
| :--- | :---: | :--- |
| **PostgreSQL Stored Procedures (`CREATE PROCEDURE`)** | **4** | **3 simple** (single-table writes) + **1 complex** (4 tables + function call) |
| **PostgreSQL Stored Functions (`CREATE FUNCTION`)** | **3** | **3 complex** (2–5 tables, `GROUP BY` + `ORDER BY`, multi-row tables) |
| **Total Database Stored Routines** | **7** | **3 simple + 4 multi-table complex** |
| **Interactive Write Transactions (`runInTransaction` / `$transaction(tx)`)** | **23** | 16 service-level multi-table workflows + 7 repository-level atomic writes |
| **Batch Read Transactions (`$transaction([...])`)** | **10** | 9 paginated `findMany` + `count` lists + 1 role-count breakdown |

---

## 1. Stored Procedures (`CREATE PROCEDURE` — Invoked via `CALL`)

### 1.1 Simple Stored Procedures (Single-Table)

Defined in [prisma/migrations/20261217233000_simple_stored_procedures/migration.sql](../../prisma/migrations/20261217233000_simple_stored_procedures/migration.sql). None of these issue `COMMIT` or `ROLLBACK`, so they participate safely inside Prisma interactive transactions (`tx`).

#### 1. `mark_notification_read`
- **Table:** `notifications` (1 table)
- **Parameters:** `IN p_notification_id uuid`, `IN p_recipient_id uuid`, `INOUT updated_count integer DEFAULT 0`
- **Called from:** `markRead` in [src/repositories/notifications.js](../../src/repositories/notifications.js) → `markRead` in [src/services/notifications.js](../../src/services/notifications.js) (`PATCH /api/v1/notifications/:notificationId/read`)
- **Functionality:** Marks a single notification as `'READ'::"NotificationStatus"` only when it belongs to `p_recipient_id`, then sets `updated_count` via `GET DIAGNOSTICS ... = ROW_COUNT`. Returns `1` if found/owned (idempotent even if already read) and `0` if missing or owned by another user (which the service turns into `404`). Serves all user types (`Client`, `Provider`, `Admin`).

#### 2. `review_provider_docs`
- **Table:** `providers` (1 table)
- **Parameters:** `IN p_provider_id uuid`, `IN p_from_status text`, `IN p_to_status text`, `IN p_admin_id uuid DEFAULT NULL`, `IN p_verified_at timestamp DEFAULT NULL`, `INOUT updated_count integer DEFAULT 0`
- **Called from:** `updateDocStatus` in [src/repositories/providers.js](../../src/repositories/providers.js) → `uploadDocs` (`REJECTED → PENDING`) and `changeDocStatus` (`PENDING/REJECTED/APPROVED` admin review) in [src/services/providers.js](../../src/services/providers.js) (`POST /api/v1/providers/me/docs`, `PATCH /api/v1/providers/:providerId/doc-status`)
- **Functionality:** Performs a concurrency-guarded status transition (`WHERE u_id = p_provider_id AND doc_status = p_from_status::"ProviderDocStatus"`), atomically updating `doc_status`, `verified_by_admin_id`, and `verified_at`. Returns `updated_count` (`0` signals a concurrent modification conflict → `409`). Executes inside `runInTransaction(tx)` alongside document inserts or provider notifications.

#### 3. `update_provider_avg_rating`
- **Table:** `providers` (1 table)
- **Parameters:** `IN p_provider_id uuid`, `IN p_avg_rating numeric DEFAULT NULL`
- **Called from:** `updateAvgRating` in [src/repositories/providers.js](../../src/repositories/providers.js) → `recomputeProviderRating` in [src/services/reviews.js](../../src/services/reviews.js) (`POST /api/v1/contracts/:contractId/review`, `PATCH /api/v1/reviews/:reviewId`, `PATCH /api/v1/reviews/:reviewId/status`)
- **Functionality:** Persists a provider's freshly recomputed `avg_rating` (or `NULL` when no published reviews remain) onto `providers.avg_rating`. Runs inside the review transaction (`tx`) so review writes and provider rating updates commit or roll back together.

---

### 1.2 Complex Stored Procedure (Multi-Table)

Defined in [prisma/migrations/20261216120000_financial_stats/migration.sql](../../prisma/migrations/20261216120000_financial_stats/migration.sql).

#### 4. `get_financial_summary`
- **Tables:** **4 tables** (`payments`, `milestones`, `contracts`, `job_applications`) + invokes `get_monthly_revenue`
- **Parameters:** `IN p_from timestamp`, `IN p_to timestamp`, and 8 `INOUT` numeric outputs (`total_collected`, `total_provider_payouts`, `total_revenue`, `outstanding_revenue`, `avg_revenue_per_milestone`, `avg_revenue_per_contract`, `avg_revenue_per_month`, `avg_contract_value`)
- **Called from:** `financialSummary` in [src/repositories/stats.js](../../src/repositories/stats.js) → `getStats` in [src/services/stats.js](../../src/services/stats.js) (`GET /api/v1/admin/stats`, Super Admin only)
- **Functionality:** Computes all platform-wide managerial financial KPIs in a single database call for the optional `[p_from, p_to]` window:
  - Joins `payments` + `milestones` to sum completed payouts (`amount`), completed platform fees (`round(amount * fee_percent / 100, 2)`), and outstanding fees on non-completed payments (`UNPAID`, `PENDING_VERIFICATION`, `REJECTED`), using `COALESCE(paid_at, created_at)` for period attribution.
  - Calls `get_monthly_revenue(p_from, p_to)` to count the active month span (`v_months`).
  - Joins `contracts` + `job_applications` to compute `avg_contract_value` (`round(avg(bid), 2)`).
  - Derives `total_collected = total_provider_payouts + total_revenue` and guards all averages with `NULLIF(..., 0)` so empty periods return `NULL` rather than division-by-zero errors.

---

## 2. PostgreSQL Stored Functions (`CREATE FUNCTION` — Invoked via `SELECT * FROM`)

PostgreSQL procedures cannot return multi-row result sets, so all table-returning analytical reports are implemented as `LANGUAGE sql STABLE` functions returning `TABLE (...)`.

#### 1. `get_monthly_revenue`
- **Migration:** [prisma/migrations/20261216120000_financial_stats/migration.sql](../../prisma/migrations/20261216120000_financial_stats/migration.sql)
- **Tables:** **2 tables** (`payments`, `milestones`)
- **Parameters:** `p_from timestamp`, `p_to timestamp`
- **Returns:** `TABLE (month text, completed_payments integer, collected numeric, revenue numeric)`
- **Called from:** `monthlyRevenue` in [src/repositories/stats.js](../../src/repositories/stats.js) → `getStats` in [src/services/stats.js](../../src/services/stats.js) (`GET /api/v1/admin/stats` under `finance.monthly`) and internally by `get_financial_summary`
- **Functionality:** Builds a continuous month series (`generate_series`) from `p_from` (or earliest paid month) up to `LEAST(p_to, now() AT TIME ZONE 'UTC')`, `LEFT JOIN`s completed payments grouped by month (`COALESCE(paid_at, created_at)`), and returns zero-filled chronological monthly totals (`completed_payments`, `collected`, `revenue`).

#### 2. `get_trade_report`
- **Migration:** [prisma/migrations/20261217230000_detailed_reports/migration.sql](../../prisma/migrations/20261217230000_detailed_reports/migration.sql)
- **Tables:** **4 tables** (`job_post_trades`, `job_posts`, `job_applications`, `contracts`)
- **Parameters:** `p_from timestamp DEFAULT NULL`, `p_to timestamp DEFAULT NULL`, `p_sort_by text DEFAULT 'total_posts'`, `p_order text DEFAULT 'desc'`
- **Returns:** `TABLE (trade text, total_posts integer, total_applications integer, total_contracts integer, min_budget numeric, max_budget numeric, avg_bid numeric)`
- **Called from:** `tradeReport` in [src/repositories/stats.js](../../src/repositories/stats.js) → `getReport` in [src/services/stats.js](../../src/services/stats.js) (`GET /api/v1/admin/reports/trades`, Super Admin only, JSON & CSV)
- **Functionality:** Detailed statistical report grouped by finishing trade (`GROUP BY jpt.type`) within `job_posts.created_at` bounds. Counts distinct posts, applications, and contracts per trade, computes `MIN(budget)`, `MAX(budget)`, and `ROUND(AVG(bid), 2)`, and sorts safely via parameterized `CASE` expressions (`NULLS LAST`) with deterministic `trade ASC` tie-breaking.

#### 3. `get_provider_performance_report`
- **Migration:** [prisma/migrations/20261217230000_detailed_reports/migration.sql](../../prisma/migrations/20261217230000_detailed_reports/migration.sql)
- **Tables:** **5 tables** (`providers`, `users`, `job_applications`, `job_posts`, `contracts`)
- **Parameters:** `p_from timestamp DEFAULT NULL`, `p_to timestamp DEFAULT NULL`, `p_sort_by text DEFAULT 'accepted_applications'`, `p_order text DEFAULT 'desc'`
- **Returns:** `TABLE (provider_name text, city text, avg_rating numeric, total_applications integer, accepted_applications integer, win_rate_pct numeric, completion_rate_pct numeric, avg_accepted_bid numeric)`
- **Called from:** `providerPerformanceReport` in [src/repositories/stats.js](../../src/repositories/stats.js) → `getReport` in [src/services/stats.js](../../src/services/stats.js) (`GET /api/v1/admin/reports/provider-performance`, Super Admin only, JSON & CSV)
- **Functionality:** Detailed statistical report grouped by provider (`GROUP BY pr.u_id, u.fname, u.lname, u.city, pr.avg_rating`, never exposing raw UUIDs). Computes total vs. accepted applications, win rate (`accepted / total * 100`), contract completion rate (`completed / total contracts * 100`, `NULL` when 0 contracts), and average accepted bid, with case-insensitive text sorting and `NULLS LAST` numeric sorting.

---

## 3. Database Transactions (`runInTransaction` & `prisma.$transaction`)

All service-layer transactions go through `runInTransaction(work)` in [src/repositories/transaction.js](../../src/repositories/transaction.js) so services remain decoupled from `prisma`.

### 3.1 Service-Layer Interactive Transactions (16 Workflows)

| # | Module & Function | File | Tables Touched | What Runs Atomically Inside `tx` |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `users.changeStatus` | [src/services/users.js](../../src/services/users.js#L76-L91) | `users`, `refresh_tokens`, `notifications` | Updates user account status (`ACTIVE`/`SUSPENDED`/`BANNED`), revokes all active refresh tokens if deactivated, and sends an `ACCOUNT_STATUS` notification. |
| 2 | `providers.uploadDocs` | [src/services/providers.js](../../src/services/providers.js#L197-L218) | `provider_verification_docs`, `providers` | Inserts uploaded document records and, if the provider was `REJECTED`, calls **`review_provider_docs`** to reset `doc_status` to `PENDING` and clear verification metadata. |
| 3 | `providers.changeDocStatus` | [src/services/providers.js](../../src/services/providers.js#L262-L293) | `providers`, `notifications` | Calls **`review_provider_docs`** with concurrency guard (`409` on `count === 0`), sends a `DOC_STATUS` notification to the provider, and reloads the updated profile. |
| 4 | `posts.changeStatus` | [src/services/posts.js](../../src/services/posts.js#L290-L302) | `job_posts`, `job_applications`, `job_invitations`, `notifications` | Performs guarded status update (`OPEN`/`IN_PROGRESS`/`COMPLETED`/`CANCELLED`/`BANNED`), cascades cancellation/ban side effects (rejecting pending applications/declining pending invitations and notifying affected parties), and reloads the post. |
| 5 | `applications.apply` | [src/services/applications.js](../../src/services/applications.js#L118-L150) | `job_applications`, `milestones`, `job_invitations`, `notifications` | Creates the application and its milestones, auto-accepts any matching `PENDING` invitation (`markAcceptedIfPending`), sends `INVITATION_STATUS` (if invited) and `NEW_APPLICATION` notifications, and attaches `noti_id`. |
| 6 | `applications.changeStatus` | [src/services/applications.js](../../src/services/applications.js#L257-L269) | `job_applications`, `contracts`, `job_posts`, `notifications` | Guarded transition (`ACCEPTED`/`REJECTED`/`WITHDRAWN`). On `ACCEPTED`, creates the `Contract`, moves an `OPEN` job post to `IN_PROGRESS`, and notifies the provider; on `REJECTED`/`WITHDRAWN`, notifies the counterpart. |
| 7 | `invitations.invite` | [src/services/invitations.js](../../src/services/invitations.js#L84-L97) | `job_invitations`, `notifications` | Creates the invitation row and sends/attaches a `NEW_INVITATION` notification to the provider. |
| 8 | `invitations.decline` | [src/services/invitations.js](../../src/services/invitations.js#L147-L159) | `job_invitations`, `notifications` | Guarded `PENDING → DECLINED` update, sends/attaches an `INVITATION_STATUS` notification to the client, and reloads the invitation. |
| 9 | `contracts.changeContractStatus` | [src/services/contracts.js](../../src/services/contracts.js#L191-L214) | `contracts`, `job_posts`, `notifications` | Guarded admin contract transition (`ACTIVE → COMPLETED/TERMINATED`), auto-completes the parent job post if all contracts are finished (`completePostIfDone`), notifies both client and provider, and reloads details. |
| 10 | `contracts.changeMilestoneStatus` | [src/services/contracts.js](../../src/services/contracts.js#L364-L389) | `milestones`, `payments`, `contracts`, `job_posts`, `notifications` | Guarded milestone transition (`PENDING`/`IN_PROGRESS`/`SUBMITTED`/`COMPLETED`/`REJECTED`). On `COMPLETED`, creates the `Payment` (`UNPAID`), notifies both parties, and if no uncompleted milestones remain, auto-completes the `Contract` and checks `completePostIfDone`. |
| 11 | `payments.reviewPayment` | [src/services/payments.js](../../src/services/payments.js#L219-L239) | `payments`, `notifications` | Guarded admin verification (`PENDING_VERIFICATION → COMPLETED/REJECTED`) recording `approved_by_admin_id` and `paid_at`, and dispatches `PAYMENT_STATUS` notifications to client and provider. |
| 12 | `reviews.createReview` | [src/services/reviews.js](../../src/services/reviews.js#L100-L113) | `reviews`, `providers`, `notifications` | Creates the review, recomputes published average rating, calls **`update_provider_avg_rating`**, and sends a `NEW_REVIEW` notification to the provider. |
| 13 | `reviews.updateReview` | [src/services/reviews.js](../../src/services/reviews.js#L133-L137) | `reviews`, `providers` | Updates the review's rating/comment, recomputes published average rating, and calls **`update_provider_avg_rating`**. |
| 14 | `reviews.changeReviewStatus` | [src/services/reviews.js](../../src/services/reviews.js#L154-L164) | `reviews`, `providers` | Guarded admin moderation (`PUBLISHED ↔ UNPUBLISHED`), recomputes published average rating, and calls **`update_provider_avg_rating`**. |
| 15 | `chats.sendMessage` | [src/services/chats.js](../../src/services/chats.js#L184-L213) | `messages`, `notifications` | Inserts the message and, if the recipient does not already have an unread `NEW_MESSAGE` notification for that chat, creates one and attaches `noti_id` to the message. |
| 16 | `chats.markChatRead` | [src/services/chats.js](../../src/services/chats.js#L224-L234) | `messages`, `notifications` | Marks all unread counterpart messages in the chat as read (`read_at = NOW()`) and marks the matching `NEW_MESSAGE` notifications as `READ`. |

---

### 3.2 Repository-Layer Interactive Transactions (7 Atomic Write Helpers)

| # | Repository & Function | File | Tables Touched | Purpose |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `authRepo.rotateRefreshToken` | [src/repositories/auth.js](../../src/repositories/auth.js#L136-L164) | `refresh_tokens` | Atomically revokes the old refresh token (guarded by `revoked_at: null` for reuse detection) and inserts the newly rotated refresh token. |
| 2 | `authRepo.changePasswordAndRevokeSessions` | [src/repositories/auth.js](../../src/repositories/auth.js#L180-L196) | `users`, `refresh_tokens` | Updates the user's password hash (guarded against concurrent password changes) and revokes all active refresh tokens. |
| 3 | `authRepo.savePasswordResetToken` | [src/repositories/auth.js](../../src/repositories/auth.js#L200-L210) | `password_reset_tokens` | Deletes any prior unused reset tokens for the user and inserts the new hashed reset token. |
| 4 | `authRepo.completePasswordReset` | [src/repositories/auth.js](../../src/repositories/auth.js#L217-L237) | `password_reset_tokens`, `users`, `refresh_tokens` | Marks the reset token used (`used_at: null` guard so each token works once), updates `users.password`, and revokes all active refresh tokens. |
| 5 | `providerRepo.updateProfile` | [src/repositories/providers.js](../../src/repositories/providers.js#L152-L157) | `providers`, `provider_trades`, `workers` / `contracting_companies` | Updates provider description, replaces `provider_trades` (`deleteMany` + `createMany`), and updates the worker or company subtype row atomically. |
| 6 | `postRepo.update` | [src/repositories/posts.js](../../src/repositories/posts.js#L123-L128) | `job_posts`, `job_post_trades` | Updates job post fields and replaces `job_post_trades` (`deleteMany` + `createMany`) atomically. |
| 7 | `applicationRepo.updateWithMilestones` | [src/repositories/applications.js](../../src/repositories/applications.js#L120-L126) | `job_applications`, `milestones` | Updates bid/start date/duration/message and replaces milestone rows (`deleteMany` + `createMany`) atomically. |

---

### 3.3 Repository-Layer Batch Read Transactions (10 Helpers)

Each of these uses `prisma.$transaction([...])` to execute paired read queries consistently in a single round-trip batch:

1. `userRepo.list` ([src/repositories/users.js](../../src/repositories/users.js#L58)) — `user.findMany` + `user.count`
2. `providerRepo.list` ([src/repositories/providers.js](../../src/repositories/providers.js#L101)) — `provider.findMany` + `provider.count`
3. `postRepo.list` ([src/repositories/posts.js](../../src/repositories/posts.js#L64)) — `jobPost.findMany` + `jobPost.count`
4. `applicationRepo.list` ([src/repositories/applications.js](../../src/repositories/applications.js#L40)) — `jobApplication.findMany` + `jobApplication.count`
5. `invitationRepo.list` ([src/repositories/invitations.js](../../src/repositories/invitations.js#L43)) — `jobInvitation.findMany` + `jobInvitation.count`
6. `contractRepo.list` ([src/repositories/contracts.js](../../src/repositories/contracts.js#L91)) — `contract.findMany` + `contract.count`
7. `paymentRepo.list` ([src/repositories/payments.js](../../src/repositories/payments.js#L53)) — `payment.findMany` + `payment.count`
8. `reviewRepo.list` ([src/repositories/reviews.js](../../src/repositories/reviews.js#L37)) — `review.findMany` + `review.count`
9. `notificationRepo.listForRecipient` ([src/repositories/notifications.js](../../src/repositories/notifications.js#L12)) — `notification.findMany` + `notification.count`
10. `statsRepo.usersByRole` ([src/repositories/stats.js](../../src/repositories/stats.js#L13)) — 3 parallel `user.count` queries (`admin`, `client`, `provider`)
