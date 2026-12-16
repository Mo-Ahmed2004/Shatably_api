# Shatably Backend — Implementation Rules

This document is the **mandatory rulebook** for AI coding agents and backend developers implementing any new feature, module, or endpoint in the Shatably backend. Every rule here must be followed from initial discovery through tests, Swagger documentation, developer review, and pull request submission.

## Companion Documentation

| Document | Purpose |
| :--- | :--- |
| [request_lifecycle.md](./request_lifecycle.md) | Step-by-step walkthrough from Prisma schema change to documented endpoint |
| [features_implementation_plan.md](./features_implementation_plan.md) | Shared-screen design, policies, status transitions, and module roadmap |
| [backend_architecture_documentation.md](../coding-standards/backend_architecture_documentation.md) | Layered MVC + Service + Repository architecture and golden rules |
| [testing_ci_swagger_cycle.md](../technologies/testing_ci_swagger_cycle.md) | Unit tests, PostgreSQL integration tests, Swagger validation, and GitHub CI |
| [docs/finished-phases/](../finished-phases/) | Record of completed phases, added files, and exported functions/helpers |

---

## 1. Discovery & Reuse First (No Duplication)

Before writing new code or adding a new endpoint, **inspect the existing codebase first** so logic and endpoints are never duplicated.

1. **Review finished phases first:** Read every file in [`docs/finished-phases/`](../finished-phases/) before planning or implementing any new phase so you know exactly what tables, helpers, constants, validators, policies, middlewares, and OpenAPI components already exist and how to reuse them.
2. **Search before creating:** Scan `src/routes/`, `src/controllers/`, `src/services/`, `src/repositories/`, `src/policies/`, `src/validations/`, `src/middlewares/`, and `src/utils/` to see what already exists.
3. **Reuse or extend existing endpoints:** Follow the *one resource, one router* rule from [features_implementation_plan.md](./features_implementation_plan.md). Never create separate per-role routers (e.g., `/client/posts`, `/provider/posts`, `/admin/posts`). Use one resource router (`/api/v1/posts`) and let policies/services scope data and permissions by `viewer`.
4. **Reuse existing functions and helpers:** Do not recreate logic that already exists. Export, import, or generalize existing helpers instead:
   - **Shared helpers & services:** Reuse `src/services/accounts.js` (`assertUserIsNew`, `buildUserData`, `resolveUserRole`, `formatProviderProfile`), `src/services/auth.js` (`issueSession`), `src/services/notifications.js` (`notify`, `notifyMany`), `src/policies/transitions.js`, and `src/repositories/transaction.js` (`runInTransaction`).
   - **Middlewares (`src/middlewares/`):** Reuse `verifyAuth`, `allowedTo`, `requireAdminRole`, `resolveMe` (`authMiddleware.js`), `uploadImage` / `uploadImages` / `uploadDocs` (`uploadMiddleware.js`), and `validate` (`validatorMiddleware.js`).
   - **Utilities (`src/utils/`):** Reuse `constants.js`, `pagination.js`, `object.js`, `storage.js`, `customError.js`, `logger.js`, `password.js`, `token.js`, and `email.js`.
5. **Keep everything aligned across layers:**
   - **File naming:** `src/routes/<module>.js`, `src/controllers/<module>.js`, `src/services/<module>.js`, `src/repositories/<module>.js`, `src/policies/<module>.js`, `src/validations/<module>Validator.js`, and `docs/yaml/<module>.yaml`.
   - **Route prefix:** Mount every module router in `src/app.js` under `/api/v1/<resource>`.
   - **Response envelope:** Always return `{ status: 'success', data: ... }` (or `{ status: 'success', message: ... }` for action-only responses, `204` with no body for logout/empty deletes). For paginated lists, use `{ status: 'success', data: { items, meta: { page, limit, total, pages } } }`.

---

## 2. Request Lifecycle Rules

Follow the strict bottom-up build order when implementing a feature and maintain a single-direction runtime flow across layers.

### Runtime Flow

```text
Client Request
  │
  ▼
1. Route (src/routes/<module>.js)              ── Auth, role guard, uploads, validate()
  │
  ▼
2. Validation (src/validations/)               ── Common + per-endpoint Zod schemas
  │
  ▼
3. Controller (src/controllers/<module>.js)    ── Thin HTTP extraction + response formatting
  │
  ▼
4. Service (src/services/<module>.js)          ── Business logic, policy checks, logging, side effects
  │   ├── Policy (src/policies/<module>.js)    ── Pure permission, scope & transition checks
  │   └── Repository (src/repositories/)       ── Prisma DB queries only
  ▼
Client Response (or Error -> errorHandlingMiddleware.js)
```

### Mandatory Implementation Order

1. **Schema & Migration (`prisma/schema.prisma`)**
   - Add or update models/enums only if required.
   - Run `npm run prisma:migrate` locally and review the generated SQL under `prisma/migrations/`.
2. **Repository (`src/repositories/<module>.js`)**
   - The **only layer** allowed to import `prisma` (`../config/DBconnection.js`).
   - Functions accept plain JS parameters (never `req`, `res`, or Zod schemas) and return raw Prisma objects.
   - Repository functions participating in multi-step transactions should accept an optional `db = prisma` parameter so services can pass a transaction client via `src/repositories/transaction.js`.
3. **Policy (`src/policies/<module>.js` & `src/policies/transitions.js`)**
   - Pure functions only (no DB queries, no `req`/`res`).
   - Encapsulate viewer relationship (`relationTo`), visibility (`canView`), UI/action capabilities (`permissionsFor`), list filters (`scopeFor`), and allowed status transitions (`TRANSITIONS`).
4. **Service (`src/services/<module>.js`)**
   - Contains business rules, viewer scoping, transaction orchestration, notifications, and structured logging.
   - Never imports `prisma` directly and never reads/writes `req` or `res`.
   - Throws operational errors (`AppError`, `NotFoundError`, etc.).
5. **Validation (`src/validations/common.js` + `src/validations/<module>Validator.js`)**
   - Define/reuse shared primitives in `common.js` and add per-endpoint Zod schemas in `<module>Validator.js`.
6. **Controller (`src/controllers/<module>.js`)**
   - **Thin HTTP adapter only:** extract `req.user`, `req.params`, `req.query`, `req.body`, call the service, set cookies/headers if needed, and send `res.status(...).json(...)`.
   - **No `try/catch`:** Express 5 forwards rejected promises from `async` handlers directly to `errorHandlingMiddleware.js`. Only use `try/catch` when HTTP-level cleanup (such as clearing auth cookies on refresh failure) is required before rethrowing.
7. **Route (`src/routes/<module>.js`) & `src/app.js`**
   - Wire auth/role middlewares (`verifyAuth`, `allowedTo`, `requireAdminRole`, `resolveMe`), upload middleware, `validate(...)`, and controller handlers.
   - Declare static routes (e.g., `/me`, `/recommended`, `/unread-count`) **before** parameterized routes (e.g., `/:id`, `/:postId`).
   - Mount the router in `src/app.js` under `/api/v1/<resource>`.
8. **Tests (`tests/unit/` & `tests/integration/`)**
   - Complete unit tests (validators, policies, services, routes, Swagger check) and PostgreSQL integration tests.
9. **Swagger (`docs/yaml/<module>.yaml`)**
   - Document all endpoints, schemas, cookies, parameters, and error responses.

### Forbidden Shortcuts

- **Never** import `prisma` in a service, policy, controller, or route.
- **Never** call a repository directly from a controller or route.
- **Never** put business rules, permission checks, or DB queries inside controllers or routes.
- **Never** return `res.status(4xx/5xx)` manually in services or controllers for errors — throw `AppError` / `NotFoundError` / `ValidationError` and let `src/middlewares/errorHandlingMiddleware.js` handle formatting.

---

## 3. Validation Layer (Common + Per-Endpoint Zod Schemas)

Input validation happens at the route boundary using `validate({ params, query, body })` from `src/middlewares/validatorMiddleware.js`.

### 3.1 Common Validation Layer (`src/validations/common.js`)

All reusable field rules and structural schemas live in `src/validations/common.js` (so modules like `authValidator.js`, `userValidator.js`, etc. never duplicate common rules):

- **Shared field primitives:** `emailField`, `passwordField`, `phoneField`, `requiredText(label, max)`, `optionalText(label, max)`
- **Shared route/query/body shapes:** `uuidParams(...names)`, `paginationQuery`, `statusBody(prismaEnum)`, and shared preprocessing helpers (e.g., positive numbers, valid dates).

**Rule:** Before writing a field validator in a feature file, check `src/validations/common.js`. If a field rule or coercion pattern will be used by more than one module, define it in `common.js` and import it.

### 3.2 Per-Endpoint Validation Schemas (`src/validations/<module>Validator.js`)

- **Every endpoint** that receives `body`, `params`, or `query` MUST have its own dedicated, named Zod schema alongside the shared `common.js` rules (for example: `createPostSchema`, `updatePostSchema`, `listPostsQuery`, `postIdParams`).
- Compose endpoint schemas from `common.js` primitives (e.g., `email: emailField`, `title: requiredText('Title', 150)`).
- Always derive enum schemas directly from Prisma enums (`import { trade_types, JobPostStatus } from '@prisma/client'`) so validation never drifts from the database schema.
- Normalize input inside Zod using `.trim()`, `.toLowerCase()`, `.default()`, `z.coerce`, or `z.preprocess()` so services receive clean, typed values.
- Use `.refine()` for cross-field rules (e.g., password confirmation matching, milestone amounts summing to bid, end date after start date).

---

## 4. Prisma Syntax & Database Rules

Keep database queries clean, readable, and predictable:

1. **Use simple to moderate Prisma syntax:**
   - Prefer standard Prisma Client operations: `findUnique`, `findFirst`, `findMany`, `create`, `update`, `updateMany`, `delete`, `deleteMany`, `count`, `aggregate`, `groupBy`, and `upsert`.
   - Use straightforward nested `create` / `include` objects (like `createProvider` in `src/repositories/auth.js`) and concise `where` filters.
   - Use `prisma.$transaction(...)` for atomic multi-step writes, paired with conditional `updateMany` status/token guards where concurrency safety matters (e.g., `where: { id, revoked_at: null }` or `where: { app_id, status: 'PENDING' }`, treating `count === 0` as a conflict/failure).
2. **Always protect sensitive fields:**
   - Define reusable `select` objects (such as `publicUserSelect` in `src/repositories/auth.js`) so sensitive fields (`password`, token hashes) are never returned to callers.
3. **Avoid over-complexity:**
   - Do **not** use raw SQL (`$queryRaw` / `$executeRaw`) or deeply convoluted dynamic query builders unless a concrete performance/capability limitation makes standard Prisma impossible.
   - **Exception (course requirement):** the financial stats stored procedures in [Phase 8](phases/phase-8-admin.md#3-schema--stored-procedures). Create them in a migration, and call them from `repositories/stats.js` with the tagged `$queryRaw` template only.
   - Keep query shaping helpers small and clear inside the repository file.

---

## 5. Descriptive Errors & Structured Logging

### 5.1 Error Handling (`src/utils/customError.js` & `src/middlewares/errorHandlingMiddleware.js`)

Throw operational errors using the shared error classes:

- `new ValidationError(fieldErrors)` → `400` (`status: 'fail'`) — normally produced automatically by `validate()`.
- `new AppError(message, statusCode)` → `4xx`/`5xx` for domain and authorization errors.
- `new NotFoundError(resource)` → `404` (`"<Resource> not found"`).

**HTTP Status Semantics:**
- `400` — Invalid input, malformed JSON, unsupported file type, invalid reset token.
- `401` — Missing, invalid, or expired authentication/refresh token, or invalid credentials.
- `403` — Authenticated user lacks role/permission, or account is `SUSPENDED`/`BANNED`.
- `404` — Resource does not exist **or** exists but is hidden from the current viewer.
- `409` — Unique constraint conflict (already registered/invited/applied) or invalid state transition.

**Descriptive Messages Rule:**
- Error messages must clearly state *what* went wrong so callers and developers know why the request failed, without leaking stack traces, SQL, or internal secrets.
  - Good: `'An account with this email already exists'`, `'Cannot change application from REJECTED to ACCEPTED'`, `'Confirmation password must match the new password'`.
  - Bad: `'Error'`, `'Failed'`, `'Invalid request'`.
- Let `errorHandlingMiddleware.js` automatically normalize `ZodError`, Prisma `P2002` (409), `P2003` (400), `P2025` (404), and malformed JSON (`entity.parse.failed` → 400).

### 5.2 Structured Logging (`src/utils/logger.js`)

Every service module must create a module-scoped child logger:

```js
import logger from '../utils/logger.js';

const postLogger = logger.child({ layer: 'service', module: 'posts' });
```

**Logging Rules:**
- **Always pass structured context first, then a clear message:**
  ```js
  postLogger.info({ userId: viewer.u_id, postId: post.post_id }, 'Job post created');
  postLogger.warn({ userId: viewer.u_id, postId, status: post.status }, 'Post edit blocked: post is not open');
  ```
- **Use appropriate levels:**
  - `debug`: routine lookups, harmless no-ops (e.g., fetched profile, reset requested for non-eligible account).
  - `info`: meaningful state changes and lifecycle milestones (signup, login, logout, password reset/change, resource created, status transitioned).
  - `warn`: expected auth failures, permission denials, invalid/expired tokens, token reuse alerts, blocked inactive accounts.
  - `error`: unexpected failures (handled centrally by `errorHandlingMiddleware.js`).
- **Never use `console.log` / `console.error` in `src/`.** Always use Pino (`logger` / `req.log`).
- **Never log sensitive data:** never include `password`, `oldPassword`, `newPassword`, raw tokens, cookies, or `resetUrl` in log metadata or messages.

---

## 6. Endpoint Documentation Comments (`@desc`, `@access`)

Every route handler in `src/routes/<module>.js` **must** have a JSDoc comment block directly above the route registration documenting at least `@desc` and `@access` (and `@route` for quick scanning):

```js
/**
 * @desc   Create a new job post
 * @route  POST /api/v1/posts
 * @access Private (Client)
 */
router.post(
  '/',
  verifyAuth,
  allowedTo(ROLES.CLIENT),
  validate({ body: createPostSchema }),
  createPost
);
```

### Standard `@access` Values

- `Public`
- `Private (Authenticated)`
- `Private (Client)`
- `Private (Provider)`
- `Private (Client, Admin)`
- `Private (Provider, Admin)`
- `Private (Client, Provider)` (chats: no admin role may access them)
- `Private (Admin - Moderator, Super Admin)`
- `Private (Admin - Super Admin)`

---

## 7. Code Organization, Utils & Global Constants

### 7.1 Grouping Related Functions Inside Each File

Within every file, **group related functions directly under one another** under clear section comments, following the pattern established in `src/services/auth.js`, `src/repositories/auth.js`, `src/controllers/auth.js`, and `src/validations/authValidator.js`:

- **Imports order:** Node built-ins (`node:*`) → third-party packages → internal modules (`../utils/`, `../repositories/`, etc.).
- **Validator files:** Shared/local field helpers → Query/Params schemas → Body schemas grouped by flow (e.g., `// Create & update`, `// Queries`, `// Status`).
- **Repository files:** Projection/select constants → Read queries (`// Find / List`) → Write operations (`// Create / Update`) → Transactional/domain operations.
- **Service files:** Logger & module helpers → Queries → Mutations → Status transitions & side effects.
- **Controller files:** Small response helpers → Handlers grouped in the same order as routes.
- **Route files:** Middleware setup & shared param validators → Grouped routes with `@desc`/`@access` comments.

### 7.2 Utils (`src/utils/`)

- Keep pure, cross-cutting helpers in `src/utils/` (e.g., `customError.js`, `logger.js`, `password.js`, `token.js`, `email.js`, `pagination.js`, `storage.js`).
- If a helper function (e.g., `pick`, pagination calculation, formatting, file handling) is needed in **two or more modules**, extract it into `src/utils/` instead of copying it between services or controllers.

### 7.3 Global Constants (`src/utils/constants.js` & Prisma Enums)

- Centralize shared domain constants in `src/utils/constants.js` using `Object.freeze(...)` (e.g., `ROLES`, `ADMIN_ROLES`, `PLATFORM_FEE_PERCENT`, pagination limits, file upload size/type limits).
- Never scatter magic strings (like `'client'`, `'provider'`, `'admin'`, `'SUPER_ADMIN'`) or hardcoded business numbers across routes, policies, services, and tests.
- Import database enums (`UserStatus`, `ProviderDocStatus`, `JobPostStatus`, `trade_types`, etc.) directly from `@prisma/client` rather than redefining string arrays manually.

---

## 8. Testing Requirements (Unit & Integration)

After completing the implementation lifecycle of a feature, write both **unit** and **integration** tests using Node's built-in test runner (`node:test` and `node:assert/strict`).

### 8.1 Unit Tests (`tests/unit/`)

Unit tests must run fast in isolation **without a database connection** (`--experimental-test-module-mocks`):

- **`tests/unit/<module>Validator.test.js`** — Valid payloads, trimming/lowercasing/coercions, missing/invalid fields, boundary lengths, enum checks, and `.refine()` errors.
- **`tests/unit/<module>Policy.test.js`** (when the module has a policy) — Every role/relation row in the permission matrix, visibility (`canView`), scopes (`scopeFor`), and valid/invalid status transitions (`TRANSITIONS`).
- **`tests/unit/<module>Service.test.js`** — Use `mock.module()` (registered before dynamically importing the service) to mock repositories, `transaction.js`, and external utilities (`email.js`). Verify business rules, expected `AppError` / `NotFoundError` status codes (`403`, `404`, `409`), logging/side effects, and notification calls.
- **`tests/unit/<module>Routes.test.js`** — Verify route wiring: `verifyAuth` (`401`), `allowedTo` / `requireAdminRole` (`403`), Zod `validate()` (`400`), and controller delegation to the service.
- **`tests/unit/swagger.test.js`** — Add every new route `[method, '/api/v1/...']` to the expected routes list so CI verifies OpenAPI coverage.

### 8.2 Integration Tests (`tests/integration/`)

Integration tests verify real HTTP requests against `src/app.js` and an isolated PostgreSQL test database (configured via `.env.test` — **never** production):

- **`tests/integration/<module>.integration.test.js`**
  - Spin up `http.createServer(app)` on ephemeral port `0` and send real `fetch()` requests.
  - Assert HTTP status codes, JSON response shapes, `Set-Cookie` / auth behavior, and actual database rows created/updated/deleted in PostgreSQL.
  - Clean test tables between tests so test cases remain independent.
  - Stub external side-effect transports (e.g., `transporter.sendMail` from `src/utils/email.js`).
  - Call `connectDB()` in `before()` and `disconnectDB()` in `after()` so the Node process exits cleanly.

---

## 9. Swagger Documentation (`docs/yaml/`)

After completing the feature and tests (or alongside them), update the OpenAPI specification:

1. Create or update `docs/yaml/<module>.yaml`. (`src/config/Swagger.js` automatically loads `./docs/yaml/**/*.yaml` with `failOnErrors: true`.)
2. Document every endpoint in the module:
   - `tags`, `summary`, `description`
   - `security` (`cookieAuth` or `refreshCookieAuth`, matching `docs/yaml/auth.yaml`)
   - `parameters` (path params, query params, pagination, filters)
   - `requestBody` schemas with constraints and realistic `examples`
   - All responses (`200`/`201`/`204`, `400` `ValidationError`, `401`, `403`, `404`, `409` `ErrorResponse`)
3. **Strict alignment check:**
   - Route paths and HTTP methods in `docs/yaml/<module>.yaml` must match `src/routes/<module>.js` and `src/app.js`.
   - Field names, required fields, lengths, and enum values must match `src/validations/<module>Validator.js` and `prisma/schema.prisma`.
   - All new paths must be asserted in `tests/unit/swagger.test.js`.

---

## 10. Verification, Developer Review & Pull Request Workflow

### 10.1 Local Verification Commands

Run these checks after your final edit (and confirm all tests pass):

```sh
# 1. Regenerate Prisma Client if prisma/schema.prisma changed
npm run prisma:generate

# 2. Apply migrations to your local test DB if migrations were added
npm run prisma:deploy

# 3. Run all unit tests + Swagger OpenAPI validation
npm run test:unit

# 4. Run PostgreSQL integration tests (requires test DB configured in .env.test)
npm run test:integration

# Optional: inspect coverage or build static Swagger docs
npm run test:coverage
npm run docs:build
```

### 10.2 Pre-PR Self-Review Checklist

Before handing off to the developer, confirm every item:

- [ ] Checked existing routes, services, repositories, validations, and utils first — no duplicated logic or duplicate role routers.
- [ ] Followed the Request Lifecycle (`schema -> repository -> policy -> service -> validator -> controller -> route -> app.js -> tests -> swagger`).
- [ ] Controllers are thin with no `try/catch` (unless clearing cookies on error) and no direct DB/repository imports.
- [ ] Services never import `prisma`; repositories use simple/moderate Prisma syntax and protect sensitive fields with `select`.
- [ ] Shared validations live in `src/validations/common.js`; every endpoint has its own named Zod schema in `src/validations/<module>Validator.js`.
- [ ] Related functions are grouped together under clear section comments; shared constants and utils are used instead of magic values.
- [ ] Descriptive `AppError` / `NotFoundError` messages and structured Pino child-logger logs (`debug`/`info`/`warn`) are in place without leaking secrets.
- [ ] Every route has `@desc` and `@access` comments above it.
- [ ] Unit tests, integration tests, and `tests/unit/swagger.test.js` are updated and passing.
- [ ] `docs/yaml/<module>.yaml` is updated and matches the implementation and validators.

### 10.3 Developer Review & Pull Request

1. **Developer run & review:** The developer runs `npm run test:unit` and `npm run test:integration`, previews `/api-docs`, and reviews the diff against these rules.
2. **Open Pull Request:** Create a PR targeting `main` using `.github/pull_request_template.md`. Keep the `<!-- ci-summary:start -->` and `<!-- ci-summary:end -->` markers intact so GitHub Actions automatically posts the endpoint and test summary.
3. **CI Gate (`.github/workflows/ci.yml`):** Both `unit-and-swagger` (`prisma:generate`, Swagger endpoint export, `tests/unit/**/*.test.js`) and `integration` (`prisma:deploy` against PostgreSQL, `tests/integration/**/*.test.js`) must pass before merging.
