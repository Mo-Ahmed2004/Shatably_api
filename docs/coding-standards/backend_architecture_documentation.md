# 🏛️ Backend Architecture Guide

Welcome to the backend architecture documentation! This guide explains our software design, directory structure, request lifecycle, and best practices so all team members can write clean, maintainable, and consistent code.

How each Shatably feature is built on top of this architecture (modules, endpoints, permissions, status machines) is described in the [Features Implementation Plan](../implementations/features_implementation_plan.md).

---

## 📌 Architecture Overview

Our backend follows the **Controller-Service-Repository** pattern built on top of a layered, decoupled architecture, with a small **Policy** layer for permissions.

The primary goal of this architecture is **Separation of Concerns**:
* **Routes** map URLs to handlers and run coarse checks (logged in? right account role?).
* **Validations & Middlewares** enforce security and data integrity.
* **Controllers** handle HTTP protocols and responses.
* **Services** contain core application and business rules.
* **Policies** decide who may see and do what (pure functions, no DB).
* **Repositories** manage database operations and query execution through Prisma.
* **Prisma schema** (`prisma/schema.prisma`) defines tables, enums and relations; migrations live in `prisma/migrations/`.

---

## 📂 Directory Structure

```text
Shatably_api/
├── docs/                    # Architectural documentation and API references
│   └── yaml/                # One OpenAPI <module>.yaml per router (served at /api-docs)
├── prisma/
│   ├── schema.prisma        # Database models, enums and relations (single source of truth)
│   ├── migrations/          # Timestamped SQL migrations (committed)
│   └── seed.js              # Seeds the first super admin
├── src/
│   ├── config/              # DB connection (Prisma singleton), Neon Object Storage client, Swagger setup
│   ├── controllers/         # Route handlers (HTTP Request & Response logic)
│   ├── middlewares/         # Auth (verifyAuth, allowedTo, requireAdminRole, resolveMe), validation, uploads, error handling
│   ├── policies/            # Pure permission + status-transition rules (no DB, no req/res)
│   ├── repositories/        # Data access layer (Prisma queries only) + transaction.js
│   ├── routes/              # One router per resource (auth.js, posts.js, ...)
│   ├── services/            # Core business logic
│   ├── utils/               # Shared helpers (logger, JWT, password, constants, pagination, storage)
│   ├── validations/         # Zod schemas: common.js + <module>Validator.js
│   ├── app.js               # Express application setup & middleware registration
│   └── server.js            # HTTP server entry point & startup listener
├── tests/
│   ├── unit/                # Policies, services (mocked repos), routes, validators, Swagger
│   └── integration/         # Real HTTP + disposable test PostgreSQL DB
├── .env                     # Local environment configuration
└── package.json             # Project dependencies and scripts
```

Every module uses the same file name in each layer: `routes/posts.js`, `controllers/posts.js`, `services/posts.js`, `repositories/posts.js`, `policies/posts.js`, `validations/postValidator.js`, `docs/yaml/posts.yaml`.

---

## 🔄 Request Lifecycle

Every HTTP request follows a strict, single-direction flow through the layers:

```text
[ Client Request ]
       │
       ▼
 1. [ routes/ ]           ---> Maps endpoint URI and HTTP method
       │
       ▼
 2. [ middlewares/ ]      ---> verifyAuth → allowedTo / requireAdminRole (coarse role checks), logs request
       │
       ▼
 3. [ validations/ ]      ---> Validates request body/params/query against Zod schema
       │
       ▼
 4. [ controllers/ ]      ---> Extracts input, passes req.user as `viewer` to the Service
       │
       ▼
 5. [ services/ ]         ---> Business rules & workflows
       │      │
       │      └──> [ policies/ ]  ---> Can this viewer see / do this? Is this status change allowed?
       ▼
 6. [ repositories/ ]     ---> Performs DB queries via Prisma (optionally inside a transaction)
       │
       ▼
 7. [ PostgreSQL ]        ---> Tables defined by prisma/schema.prisma
       │
       ▼
[ Client Response ]      <--- Returns JSON payload (plus `permissions` for shared screens) and HTTP code
```

---

## 🧱 Layer Responsibilities & Rules

### 1. `routes/`
* **Purpose:** Maps endpoints (e.g., `POST /api/v1/posts`) to the respective controllers and middlewares.
* **Rule:** Keep routes clean! No business or controller logic should live inside route files.
* **Rule:** One resource, one router. There are no per-role routers (`/client/posts`, `/admin/posts`); clients, providers and admins call the same endpoints. Only admin-only features (managing admins, stats) live under `/admin`.

### 2. `middlewares/`
* **Purpose:** Runs code before or after the main request handler (e.g., JWT authentication, role checks, file uploads, global error handling).
* **Rule:** Middlewares should either call `next()` to pass execution along or return an error response immediately.
* **Rule:** Middlewares only do **coarse** checks: `allowedTo('client')` ("only clients can create posts"), `requireAdminRole(SUPER_ADMIN)` ("only super admins see stats").

### 3. `validations/`
* **Purpose:** Validates and sanitizes incoming payload structure (`req.body`, `req.query`, `req.params`).
* **Rule:** Catch invalid inputs **before** they reach the controller or service layers. Shared fields live in `validations/common.js`.

### 4. `controllers/`
* **Purpose:** Accepts client inputs (`req`), calls the appropriate service with `req.user` as the `viewer`, and returns the response (`res`).
* **Rule:** Controllers should be thin! **Do not write business logic or database queries here.**

### 5. `services/`
* **Purpose:** Encapsulates core application logic (e.g., creating a contract when an application is accepted, sending notifications, recomputing ratings).
* **Rule:** Services must be database-agnostic. They communicate with the database exclusively through Repositories.
* **Rule:** Services ask **policies** for permission decisions and return a `permissions` object with shared-screen data, so the frontend never re-implements role logic.
* **Rule:** Every status change for an entity goes through **one** service function (e.g., `applicationService.changeStatus`), so side effects run no matter who triggered the change.
* **Rule:** Services send notifications (inside their own transaction); controllers never do.

### 6. `policies/`
* **Purpose:** Pure functions that answer "how is this viewer related to this record?", "may they see it?", "what may they do now?" and "which status transitions are allowed?" (`policies/transitions.js`).
* **Rule:** No DB access and no `req`/`res`. The service passes in everything the policy needs. This makes policies reusable across services and easy to unit-test.

### 7. `repositories/`
* **Purpose:** Abstracts database access (e.g., `findPostById`, `createApplication`).
* **Rule:** All Prisma calls, raw SQL and complex filters belong here.
* **Rule:** Every function takes an optional `db` argument (defaulting to `prisma`) so services can run several repository calls in one transaction (`repositories/transaction.js`).

### 8. `prisma/`
* **Purpose:** `schema.prisma` defines database tables, enums and relations. Change it, then run `npm run prisma:migrate` to create a migration.

### 9. `config/` & `utils/`
* **`config/`**: Centralized configuration management (DB connection, Neon Object Storage S3 client, Swagger).
* **`utils/`**: Reusable pure helpers (token signing, password hashing, constants such as `ROLES` / `ADMIN_ROLES`, pagination, file storage).

### 10. `app.js` vs `server.js`
* **`app.js`**: Configures the Express instance (attaches global middlewares, mounts routes under `/api/v1`). Imported by test suites for integration testing without listening on a port.
* **`server.js`**: Imports `app.js`, establishes DB connections, and starts the server via `app.listen()`.

---

## ⚡ Golden Rules for Teammates

1. **Keep Layers Isolated:** Never call a Repository directly from a Controller. Always pass through a Service.
2. **Never Write Business Logic in Controllers:** Controllers only handle HTTP concerns (`req`, `res`, HTTP status codes).
3. **Validate Early:** Validate incoming payloads at the boundary (`validations/`) before processing.
4. **Permissions Live in Policies:** Routes check the account role; policies check ownership and state. Never scatter `if (role === ...)` checks across services or the frontend.
5. **404 vs 403 vs 409:** Return `404` when the viewer can't see a record, `403` when they can see it but can't act, and `409` when the action isn't allowed from the current status.
6. **Throw Custom Errors:** Throw meaningful errors in services/repositories and let the central error-handling middleware format the final HTTP response.
7. **Write Unit Tests:** Place unit/integration tests in `tests/` reflecting the structure of `src/`. Policies are the highest-value tests.
