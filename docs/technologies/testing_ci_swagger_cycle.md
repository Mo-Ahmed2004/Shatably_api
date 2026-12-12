# Testing, GitHub Workflows & Swagger Documentation Cycle

This guide explains **how** and **why** Swagger documentation, Node.js tests (`node:test`), Prisma, and GitHub Actions workflows work together as one quality cycle in the Shatably backend — starting from your completed auth endpoints and repeating for every future feature.

---

## 1. Where Things Stand & The Big Picture

Right now in Shatably:

- **Swagger is wired up:** `swagger-jsdoc` and `swagger-ui-express` are installed, `src/config/Swagger.js` scans `./docs/yaml/**/*.yaml`, and `src/app.js` serves Swagger UI at `/api-docs`. `docs/yaml/auth.yaml` documents the auth module.
- **Auth endpoints are implemented:** All 9 routes in `src/routes/auth.js` (`/signup/client`, `/signup/provider`, `/login`, `/refresh`, `/logout`, `/me`, `/request-password-reset`, `/reset-password`, `/change-password`) work across `validations/`, `controllers/`, `services/`, and `repositories/`.
- **Tests & CI exist for auth:** `tests/unit/` (validator, utils, middleware, service, routes, Swagger) and `tests/integration/auth.integration.test.js`, run by `.github/workflows/ci.yml`.
- **Next modules:** the remaining features (posts, applications, contracts, payments, …) follow the [Features Implementation Plan](../implementations/features_implementation_plan.md), whose testing strategy (§14) adds **policy** tests and a full hiring-flow integration test on top of this cycle.

Think of the remaining cycle as three questions answered automatically on every change:

1. **Swagger (`docs/yaml/`):** *What does the API promise?* (The public HTTP contract.)
2. **Node Tests (`tests/`):** *Does the code actually keep that promise?* (Local & automated verification.)
3. **GitHub Workflows (`.github/workflows/`):** *Did those checks pass before merging into `main`?* (Automated gatekeeping.)

```text
  [1. Code + Prisma Schema]
      Model / Migrations / MVC layers + policies (auth endpoints done)
             │
             ▼
  [2. Swagger Documentation (docs/yaml/)]
      Describe paths, cookie auth, payloads & error responses
             │
             ▼
  [3. Node Tests (node --test)]
      ├── Unit tests       (policies, Zod rules, helpers, middlewares, mocked services)
      ├── Swagger check    (YAML parses cleanly & covers existing routes)
      └── Integration      (app.js + dedicated test PostgreSQL DB — never production)
             │
             ▼
  [4. Push & Pull Request ──► GitHub Actions Workflow]
      Installs deps ─► prisma:generate ─► Unit & Swagger checks
                    ─► Postgres service ─► prisma:deploy ─► Integration tests
             │
             └── All green? Safe to review & merge to main
```

---

## 2. What Is the Function of Prisma in This Cycle?

Prisma is not just a query builder for runtime requests — it plays a specific role at **every stage** of documentation, testing, and CI:

| Stage in Cycle | Prisma's Function | Why It Matters in Shatably |
| :--- | :--- | :--- |
| **1. Schema & Migrations** (`prisma/schema.prisma`, `prisma/migrations/`) | Acts as the **single source of truth** for tables, enums (`trade_types`, `UserStatus`), unique constraints (`email`, `phone_num`), and cascade rules (`onDelete: Cascade`). | Ensures your local DB, teammates' DBs, and GitHub CI's test DB all run the exact same table structure. |
| **2. Swagger Contract Alignment** | Defines the exact database constraints and enums that Swagger documents. | For example, `trade_types` values, `PENDING` default `doc_status`, `Decimal` serialization (`hourly_rate`), and `409` conflicts from unique constraints (`P2002`) all originate in Prisma's schema. |
| **3. Client Generation (`npm run prisma:generate`)** | Builds `@prisma/client` inside `node_modules` from `prisma/schema.prisma`. | **Even unit tests with no database need this step**, because files like `src/validations/authValidator.js` import `{ trade_types } from '@prisma/client'`. Without generating the client first, importing validators or `src/app.js` fails. |
| **4. Mocking Boundary in Unit Tests** | Keeps DB logic isolated inside `src/repositories/` (using `src/config/DBconnection.js`). | Because `src/services/auth.js` never calls `prisma` directly and only calls `src/repositories/auth.js`, unit tests can mock the repository layer and test auth rules (login, refresh reuse detection, duplicate checks) in milliseconds without PostgreSQL. |
| **5. Test DB Integration & CI (`npm run prisma:deploy`)** | Replays committed SQL files in `prisma/migrations/` against an isolated, disposable test database and manages connections (`connectDB` / `disconnectDB`). | Verifies behavior mocks cannot prove (real SQL transactions, `P2002` unique errors, cascades) without ever touching production. |

### Key Prisma Rules for Testing & CI

- **Use `prisma:deploy` (not `prisma:migrate`) in CI:** `prisma migrate dev` is interactive and meant for creating new migrations locally. In automated GitHub workflows, always run `npm run prisma:deploy` (`npx prisma migrate deploy`) to apply existing migrations deterministically.
- **Prisma 7 config requirement (`prisma7.config.ts`):** `prisma7.config.ts` reads `env("DATABASE_URL_UNPOOLED")` via `prisma/config`, which throws if that variable is missing. Even in a unit-test CI job that does not connect to PostgreSQL, define a placeholder `DATABASE_URL_UNPOOLED` in the workflow environment so `npm run prisma:generate` succeeds.
- **Clean shutdown in integration tests:** `src/config/DBconnection.js` creates a `pg.Pool` for `PrismaPg`. Integration test files should call `connectDB()` in setup and `disconnectDB()` in teardown (`after`) so Node exits cleanly instead of hanging on open DB sockets.

---

## 3. Stage 1 — Documenting Endpoints with Swagger (`docs/yaml/`)

Swagger is already installed and mounted in `src/app.js` (`/api-docs`), waiting for OpenAPI YAML files in `docs/yaml/`.

### How Swagger Connects to the Cycle

1. **Contract for consumers & reviewers:** Writing `docs/yaml/auth.yaml` exposes all 9 auth routes in the browser UI (`/api-docs`), including request schemas, cookie behavior (`accessToken` and `refreshToken` `HttpOnly` cookies), and `400`/`401`/`403`/`404`/`409` error structures.
2. **Test input, not just static docs:** Once `docs/yaml/auth.yaml` exists, your test suite can verify that every YAML file parses cleanly and that every route mounted in Express has a matching OpenAPI entry.

### What to Document for Auth

- **Security schemes (`cookieAuth`):** Use OpenAPI `type: apiKey` with `in: cookie` (`accessToken` and `refreshToken`), because Shatably uses `HttpOnly` cookies rather than `Bearer` headers.
- **Discriminated schemas:** Match `providerSignupSchema` in `src/validations/authValidator.js` (`provider_type: "worker"` vs `"contracting_company"`) and the `trade_types` enum from `prisma/schema.prisma`.
- **Error shapes:** Reference shared `ValidationError` (`400` with `errors[]`) and `ErrorResponse` (`401`/`403`/`409`) matching `src/middlewares/errorHandlingMiddleware.js`.

### Important `swagger-jsdoc` Behavior to Know

By default, `swaggerJsdoc(options)` in `src/config/Swagger.js` logs YAML parse errors to the console **without throwing an error**. Adding `failOnErrors: true` to the Swagger options (or inside your Swagger test) forces broken YAML syntax to fail immediately during testing and CI.

---

## 4. Stage 2 — Initializing & Writing Tests with Node (`node:test`)

Shatably runs on Node.js with ESM (`"type": "module"` in `package.json`). Node's built-in test runner (`node:test` + `node:assert/strict`) gives you test discovery, assertions, mocking, HTTP testing (via `node:http` + `fetch`), and coverage without adding Jest or Vitest.

### 4.1 — Initializing the Test Setup

1. **Add scripts to `package.json`:**
   - `test` / `test:unit`: runs unit & Swagger validation tests without requiring a live database.
   - `test:integration`: runs HTTP + PostgreSQL tests against a dedicated test database.
   - `test:watch` and `test:coverage`: useful locally while developing (`--watch`, `--experimental-test-coverage`).

   Recommended command pattern:

   ```sh
   node --env-file-if-exists=.env --experimental-test-module-mocks --test "tests/unit/**/*.test.js"
   ```

   - **Quoted glob (`"tests/unit/**/*.test.js"`):** Node expands the glob itself, so it works identically on Windows and Linux CI and does not error on empty folders.
   - **`--env-file-if-exists=.env`:** Loads `.env` locally if present, and safely skips it in GitHub Actions where environment variables come from the workflow file.
   - **`--experimental-test-module-mocks`:** Required in Node 24 to mock ESM dependencies (such as mocking `src/repositories/auth.js` in service tests).
   - **`NODE_ENV=test` & `LOG_LEVEL=silent`:** Keeps `src/utils/logger.js` from formatting or flooding test output with Pino logs.

2. **Split `tests/` into two clear tiers:**
   - **`tests/unit/` (fast, isolated, no DB):**
     - **Policies (`<module>Policy.test.js`) — highest value:** Policies in `src/policies/` are pure functions, so they need no mocks. Write one table-driven test per policy file covering every row of the permission matrix and every transition in `TRANSITIONS` with each actor (owner, applicant, admin, unrelated user).
     - **Validators (`authValidator.js`):** Test valid/invalid inputs, trimming/lowercasing, discriminated unions (`worker` vs `contracting_company`), and duplicate `trades`.
     - **Utilities & Middlewares (`token.js`, `authMiddleware.js`):** Test JWT signing/verification, SHA-256 hashing, missing/expired `accessToken` cookies (`401`), and `allowedTo()` role checks (`403`).
     - **Services (`services/auth.js`):** Use `mock.module()` (registered before importing the service) to stub `repositories/auth.js` and `utils/email.js` so business logic—like duplicate `409` checks, inactive user `403`, and refresh-token reuse detection—runs purely in memory. For feature modules, also stub `repositories/transaction.js` (`runInTransaction: (fn) => fn({})`) and assert not found / hidden → `404`, wrong actor → `403`, wrong state → `409`, and that side effects (contract created, notification sent, rating recomputed) were called.
     - **Routes (`<module>Routes.test.js`):** Check the wiring: `verifyAuth`, `allowedTo`, `requireAdminRole`, and validation `400`s (same style as `authRoutes.test.js`).
     - **Swagger Contract (`swagger.test.js`):** Run `swaggerJsdoc` with `failOnErrors: true`, assert all auth paths exist in `spec.paths`, and confirm `GET /api-docs/` responds with `200` on an ephemeral `http.createServer(app)` port.
   - **`tests/integration/` (real HTTP + isolated test PostgreSQL — never production):**
     - Here "real PostgreSQL" means an **actual PostgreSQL server** (as opposed to a mocked JavaScript object), running on a **separate, disposable test database** (such as a local `shatably_test` DB via `.env.test`, or a temporary Postgres container in GitHub Actions) — **never** your production database.
     - Imports `src/app.js` (which configures Express without calling `app.listen()`, unlike `src/server.js`), starts it on port `0`, sends real `fetch()` requests, checks `Set-Cookie` headers (`accessToken`, `refreshToken`), verifies rows in the test DB, cleans tables between tests, and calls `disconnectDB()` at the end.
     - Stub `transporter.sendMail` (from `src/utils/email.js`) so password-reset tests never try to reach an external SMTP server.
     - **Hiring flow (`hiringFlow.integration.test.js`):** once the feature modules exist, run the full flow from the plan's §9.1 end to end: post → apply → accept (contract) → milestone done → client confirms (payment created) → client uploads proof → admin approves → contract completed → review.

---

## 5. Stage 3 — Automating the Cycle with GitHub Workflows (`.github/workflows/`)

A GitHub Actions workflow runs your checks automatically on GitHub's runners every time you push or open a Pull Request against `main`.

### How a Two-Job CI Workflow Maps to This Cycle

A workflow file (for example `.github/workflows/ci.yml`) triggered on `push` and `pull_request` to `main` typically splits into two sequential jobs:

1. **Job 1: `unit-and-swagger` (Fast Feedback — ~20–30s)**
   - **Checks out code** and sets up **Node.js 24** with npm caching.
   - **Installs exact lockfile dependencies** via `npm ci` (faster and stricter than `npm install`).
   - **Runs `npm run prisma:generate`** (with a placeholder `DATABASE_URL_UNPOOLED` in `env:` so `prisma7.config.ts` succeeds).
   - **Runs `npm run test:unit`**, which simultaneously validates your Zod/auth unit logic **and** verifies your Swagger YAML documentation parses cleanly and matches your routes.

2. **Job 2: `integration` (Runs `needs: unit-and-swagger`)**
   - **Starts a clean `postgres` service container** inside GitHub Actions with a health check.
   - **Installs deps & generates Prisma Client** (`npm ci`, `npm run prisma:generate`).
   - **Applies database migrations** with `npm run prisma:deploy` against the service container.
   - **Runs `npm run test:integration`** with test environment variables (`JWT_ACCESS_SECRET`, `DATABASE_URL_POOLED`, `DATABASE_URL_UNPOOLED`, `NODE_ENV=test`, `LOG_LEVEL=silent`).

### Turning CI Into a Merge Gate

In your GitHub repository under **Settings → Branches → Branch protection rules** for `main`:
- Require a Pull Request before merging.
- Require both workflow status checks (`unit-and-swagger` and `integration`) to pass before merging.

This guarantees that broken auth behavior, failing migrations, or malformed Swagger YAML never reach `main`.

---

## 6. Daily Developer Cycle Checklist

Repeat these steps for `auth` now and for every new endpoint you build next:

- [ ] **Schema & MVC:** Update `prisma/schema.prisma`, run `npm run prisma:migrate`, and implement repository → service (+ policy) → validator → controller → route → `src/app.js` (see [request_lifecycle.md](../implementations/request_lifecycle.md)).
- [ ] **Swagger:** Document the endpoints in `docs/yaml/<resource>.yaml` (one file per router) and preview at `http://localhost:3000/api-docs`.
- [ ] **Node Tests:** Add policy, service, route and validator tests + Swagger path check in `tests/unit/`, and HTTP/DB flow tests in `tests/integration/`.
- [ ] **Local Verify:** Run `npm test` (and `npm run test:integration` against your local test DB).
- [ ] **PR & Workflow:** Push your branch, open a PR to `main`, and verify all GitHub Actions checks (Prisma generate/deploy, Swagger validation, Node unit & integration tests) pass before merging.
