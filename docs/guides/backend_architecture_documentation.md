# 🏛️ Backend Architecture Guide

Welcome to the backend architecture documentation! This guide explains our software design, directory structure, request lifecycle, and best practices so all team members can write clean, maintainable, and consistent code.

---

## 📌 Architecture Overview

Our backend follows the **Controller-Service-Repository** pattern built on top of a layered, decoupled architecture. 

The primary goal of this architecture is **Separation of Concerns**:
* **Controllers** handle HTTP protocols and responses.
* **Validations & Middlewares** enforce security and data integrity.
* **Services** contain core application and business rules.
* **Repositories** manage database operations and query execution.
* **Models** define data schemas and persistent entity structures.

---

## 📂 Directory Structure

```text
backend/
├── docs/                 # Architectural documentation and API references
├── src/
│   ├── config/           # Environment variables, DB setups, & third-party integrations
│   ├── controllers/      # Route handlers (HTTP Request & Response logic)
│   ├── middlewares/      # Express middlewares (Auth, error handling, rate limiting)
│   ├── migrations/       # Database schema migrations and seed scripts
│   ├── models/           # Database schemas and ORM/ODM model definitions
│   ├── repositories/     # Data access layer (SQL / ORM database queries)
│   ├── routes/           # Endpoint definitions and URI mapping
│   ├── services/         # Core business logic
│   ├── utils/            # Shared helpers (Logger, JWT, crypto functions)
│   ├── validations/      # Input validation schemas (Zod, Joi, etc.)
│   ├── app.js            # Express application setup & middleware registration
│   └── server.js         # HTTP server entry point & startup listener
├── tests/                # Unit, integration, and e2e test suites
├── .env                  # Local environment configuration
└── package.json          # Project dependencies and scripts
```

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
 2. [ middlewares/ ]      ---> Authenticates token, rate-limits, logs request
       │
       ▼
 3. [ validations/ ]      ---> Validates request body/params against schema
       │
       ▼
 4. [ controllers/ ]      ---> Extracts request params/body, invokes Service
       │
       ▼
 5. [ services/ ]         ---> Executes business rules & workflows
       │
       ▼
 6. [ repositories/ ]     ---> Performs DB queries via ORM / Raw SQL
       │
       ▼
 7. [ models/ ]           ---> Interacts directly with Database
       │
       ▼
[ Client Response ]      <--- Returns JSON payload and appropriate HTTP code
```

---

## 🧱 Layer Responsibilities & Rules

### 1. `routes/`
* **Purpose:** Maps endpoints (e.g., `POST /api/v1/users/login`) to the respective controllers and middlewares.
* **Rule:** Keep routes clean! No business or controller logic should live inside route files.

### 2. `middlewares/`
* **Purpose:** Runs code before or after the main request handler (e.g., JWT authentication, global error handling, CORS, rate limiting).
* **Rule:** Middlewares should either call `next()` to pass execution along or return an error response immediately.

### 3. `validations/`
* **Purpose:** Validates and sanitizes incoming payload structure (`req.body`, `req.query`, `req.params`).
* **Rule:** Catch invalid inputs **before** they reach the controller or service layers.

### 4. `controllers/`
* **Purpose:** Accepts client inputs (`req`), calls the appropriate service, and returns the response (`res`).
* **Rule:** Controllers should be thin! **Do not write business logic or database queries here.**

### 5. `services/`
* **Purpose:** Encapsulates core application logic (e.g., calculating pricing, sending confirmation emails, enforcing permissions).
* **Rule:** Services must be database-agnostic. They communicate with the database exclusively through Repositories.

### 6. `repositories/`
* **Purpose:** Abstracts database access (e.g., `getUserById`, `createOrder`).
* **Rule:** All raw SQL queries, ORM/ODM method calls, and complex filters belong here.

### 7. `models/`
* **Purpose:** Defines database tables, documents, or schema structures.

### 8. `config/` & `utils/`
* **`config/`**: Centralized configuration management (parsing `.env`, setting up DB connections, Redis, AWS SDKs).
* **`utils/`**: Reusable pure functions (e.g., token signing, password hashing, standard API response wrappers).

### 9. `app.js` vs `server.js`
* **`app.js`**: Configures the Express instance (attaches global middlewares, mounts routes). Imported by test suites for integration testing without listening on a port.
* **`server.js`**: Imports `app.js`, establishes DB connections, and starts the server via `app.listen()`.

---

## ⚡ Golden Rules for Teammates

1. **Keep Layers Isolated:** Never call a Repository directly from a Controller. Always pass through a Service.
2. **Never Write Business Logic in Controllers:** Controllers only handle HTTP concerns (`req`, `res`, HTTP status codes).
3. **Validate Early:** Validate incoming payloads at the boundary (`validations/`) before processing.
4. **Throw Custom Errors:** Throw meaningful errors in services/repositories and let the central error-handling middleware format the final HTTP response.
5. **Write Unit Tests:** Place unit/integration tests in `tests/` reflecting the structure of `src/`.