# Request Lifecycle — From Migration to Documented Endpoint

This guide walks through every step a backend developer follows to create a **new endpoint** in Shatably, from the Prisma schema change all the way to a Swagger-documented, validated API route.

We will build a complete **Category** resource (`GET /api/v1/categories/:id` and `POST /api/v1/categories`) as a running example. Category is a simple, public resource, so it skips authentication and policies. For a real Shatably module where access depends on **who** is asking (posts, applications, contracts…), also follow [Step 9](#step-9--protected--shared-resources-auth--policies) and the worked posts example in the [Features Implementation Plan, §6](features_implementation_plan.md#6-module-template-worked-example-posts).

**Naming:** every layer uses the same file name for a module, matching the existing auth module (`routes/auth.js`, `controllers/auth.js`, `services/auth.js`, `repositories/auth.js`, `validations/authValidator.js`, `docs/yaml/auth.yaml`). All routers are mounted under `/api/v1`.

---

## The Big Picture

```
1. Schema (prisma/schema.prisma)
       │  npx prisma migrate dev
       ▼
2. Repository (src/repositories/)
       │
       ▼
3. Service (src/services/)  ──►  Policy (src/policies/)  ← only for protected resources (Step 9)
       │
       ▼
4. Validation (src/validations/)
       │
       ▼
5. Controller (src/controllers/)
       │
       ▼
6. Route (src/routes/)  ←  wires validate() + controller
       │
       ▼
7. Register in app.js
       │
       ▼
8. Swagger YAML (docs/yaml/)
```

Each step depends on the one above it. Follow the order.

---

## Step 1 — Define the Model in Prisma

Open `prisma/schema.prisma` and add the new table:

```prisma
model Category {
  id          Int      @id @default(autoincrement())
  name        String   @unique
  description String?
  createdAt   DateTime @default(now()) @map("created_at")

  @@map("categories")   // table name in PostgreSQL
}
```

Then run the migration:

```bash
npm run prisma:migrate
```

This runs `npx prisma migrate dev`, which:

1. Compares your schema to the current database.
2. Generates a timestamped SQL migration file in `prisma/migrations/`.
3. Applies the migration to your development database.
4. Regenerates the Prisma Client so `prisma.category` is available.

> **Tip:** Always review the generated SQL file before committing — it shows exactly what will run against the database.

---

## Step 2 — Create the Repository

The repository is the **only layer** that imports `prisma` and touches the database.

**`src/repositories/categories.js`**

```js
import prisma from "../config/DBconnection.js";

// `db` defaults to the shared client; a service passes a transaction client instead
export const create = async (data, db = prisma) => {
  return db.category.create({ data });
};

export const findById = async (id, db = prisma) => {
  return db.category.findUnique({ where: { id } });
};

export const findAll = async (db = prisma) => {
  return db.category.findMany({ orderBy: { name: "asc" } });
};
```

**Rules:**
- One repository file per resource (`repositories/categories.js`, `repositories/auth.js`, etc.).
- Functions take plain JavaScript objects — never `req`, `res`, or Zod schemas.
- Every function accepts an optional `db` argument (default `prisma`) so services can group several writes in one transaction with `runInTransaction` from `repositories/transaction.js`.
- Return raw Prisma results — no formatting, no error handling.

---

## Step 3 — Create the Service

The service contains **business logic** and throws operational errors when something is wrong.

**`src/services/categories.js`**

```js
import * as categoryRepository from "../repositories/categories.js";
import { NotFoundError } from "../utils/customError.js";

export const createCategory = async (categoryData) => {
  // Business rule: could check for duplicates, enforce limits, etc.
  return categoryRepository.create(categoryData);
};

export const getCategoryById = async (id) => {
  const category = await categoryRepository.findById(id);
  if (!category) throw new NotFoundError("Category");
  return category;
};

export const getAllCategories = async () => {
  return categoryRepository.findAll();
};
```

**Rules:**
- Never import `prisma` — only call repository functions.
- Throw `AppError`, `NotFoundError`, or other `customError` subclasses — never use `res.status(...)` here.
- If a Prisma unique constraint fires (e.g., duplicate `name`), it bubbles up to the global error handler, which normalises `P2002` into a `409 Conflict` automatically.

---

## Step 4 — Create the Validation Schema

Define the Zod schemas the route will use.

**`src/validations/categoryValidator.js`**

```js
import { z } from "zod";

export const createCategorySchema = z.object({
  name: z
    .string({ error: "Name is required" })
    .min(2, "Name must be at least 2 characters")
    .max(50, "Name must be at most 50 characters")
    .trim(),
  description: z
    .string()
    .max(200, "Description must be at most 200 characters")
    .trim()
    .optional(),
});

export const categoryIdSchema = z.object({
  id: z
    .string()
    .regex(/^\d+$/, "ID must be a positive integer")
    .transform(Number),
});
```

**Rules:**
- One validator file per resource in `src/validations/`.
- Export named schemas — `createXxxSchema`, `updateXxxSchema`, `xxxIdSchema`.
- Use `.trim()`, `.default()`, `.transform()` so the controller receives clean data.

---

## Step 5 — Create the Controller

Controllers are **thin** — they call the service and format the HTTP response.

**`src/controllers/categories.js`**

```js
import * as categoryService from "../services/categories.js";

export const createCategory = async (req, res) => {
  const category = await categoryService.createCategory(req.body);
  res.status(201).json({ status: "success", data: category });
};

export const getCategoryById = async (req, res) => {
  const category = await categoryService.getCategoryById(req.params.id);
  res.json({ status: "success", data: category });
};

export const getAllCategories = async (req, res) => {
  const categories = await categoryService.getAllCategories();
  res.json({ status: "success", data: categories });
};
```

**Why no `try/catch`?**

Express 5 automatically catches any rejected promise from an `async` handler and forwards it to `next(err)`. The global error handler (`errorHandlingMiddleware.js`) takes it from there. No `try/catch`, no wrapper functions.

---

## Step 6 — Create the Route

The route **wires** the validation middleware and the controller together.

**`src/routes/categories.js`**

```js
import { Router } from "express";
import validate from "../middlewares/validatorMiddleware.js";
import {
  createCategorySchema,
  categoryIdSchema,
} from "../validations/categoryValidator.js";
import {
  createCategory,
  getCategoryById,
  getAllCategories,
} from "../controllers/categories.js";

const router = Router();

router.post("/", validate({ body: createCategorySchema }), createCategory);
router.get("/:id", validate({ params: categoryIdSchema }), getCategoryById);
router.get("/", getAllCategories);

export default router;
```

**How `validate()` works:**
- Accepts `{ body, params, query }` — any combination.
- Validates all sources in one middleware call.
- On failure: throws `ValidationError` → global error handler → `400` with field errors.
- On success: overwrites `req.body`/`req.params`/`req.query` with clean, transformed data.

---

## Step 7 — Register in `app.js`

Open `src/app.js` and add one line in the routes section:

```js
import categoryRouter from './routes/categories.js';

// inside the routes section:
app.use('/api/v1/categories', categoryRouter);
```

The route is now live. Test it:

```bash
# Create a category
curl -X POST http://localhost:3000/api/v1/categories \
  -H "Content-Type: application/json" \
  -d '{"name": "Electronics", "description": "Gadgets and devices"}'

# Get by ID
curl http://localhost:3000/api/v1/categories/1

# Trigger a validation error
curl -X POST http://localhost:3000/api/v1/categories \
  -H "Content-Type: application/json" \
  -d '{"name": "X"}'
```

---

## Step 8 — Document with Swagger (OpenAPI YAML)

Swagger YAML files live in `docs/yaml/`. Create one per resource.

**`docs/yaml/categories.yaml`**

```yaml
paths:
  /api/v1/categories:
    get:
      tags: [Categories]
      summary: List all categories
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  status:
                    type: string
                    example: success
                  data:
                    type: array
                    items:
                      $ref: "#/components/schemas/Category"
    post:
      tags: [Categories]
      summary: Create a category
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties:
                name:
                  type: string
                  minLength: 2
                  maxLength: 50
                  example: Electronics
                description:
                  type: string
                  maxLength: 200
                  example: Gadgets and devices
      responses:
        "201":
          description: Created
          content:
            application/json:
              schema:
                type: object
                properties:
                  status:
                    type: string
                    example: success
                  data:
                    $ref: "#/components/schemas/Category"
        "400":
          description: Validation failed
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ValidationError"

  /api/v1/categories/{id}:
    get:
      tags: [Categories]
      summary: Get a category by ID
      parameters:
        - in: path
          name: id
          required: true
          schema:
            type: integer
            minimum: 1
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  status:
                    type: string
                    example: success
                  data:
                    $ref: "#/components/schemas/Category"
        "404":
          description: Category not found

components:
  schemas:
    Category:
      type: object
      properties:
        id:
          type: integer
          example: 1
        name:
          type: string
          example: Electronics
        description:
          type: string
          nullable: true
          example: Gadgets and devices
        createdAt:
          type: string
          format: date-time

    ValidationError:
      type: object
      properties:
        status:
          type: string
          example: fail
        message:
          type: string
          example: Validation failed
        errors:
          type: array
          items:
            type: object
            properties:
              field:
                type: string
                example: name
              message:
                type: string
                example: Name must be at least 2 characters
```

Swagger picks this up automatically because `src/config/Swagger.js` already scans `docs/yaml/**/*.yaml`. Restart the server and visit `http://localhost:3000/api-docs` to see the new endpoints.

---

## Step 9 — Protected & Shared Resources (Auth + Policies)

Categories are public, but most Shatably resources are not: a client, a provider and an admin open the **same** post, contract or payment screen and must see and do different things. These resources add four things on top of Steps 1–8 (full rules in the [Features Implementation Plan, §2](features_implementation_plan.md#2-core-design-rules-how-we-avoid-redundancy)):

**1. Route: coarse checks only.** `verifyAuth` sets `req.user = { u_id, role }`. `allowedTo(...)` restricts by account role, and `requireAdminRole(...)` by admin sub-role. One router per resource, never one per role.

```js
router.post("/", verifyAuth, allowedTo("client"), validate({ body: createPostSchema }), createPost);
router.get("/:postId", verifyAuth, validate({ params: postIdParams }), getPost); // every role
```

**2. Controller: pass the viewer.**

```js
export const getPost = async (req, res) => {
  const result = await postService.getPost(req.user, req.params.postId);
  res.json({ status: "success", data: result });
};
```

**3. Policy: fine checks as pure functions** in `src/policies/<module>.js` (no DB, no `req`/`res`): `relationTo`, `canView`, `permissionsFor`, `scopeFor`. Status changes are checked against the single `TRANSITIONS` table in `src/policies/transitions.js`.

**4. Service: load, ask the policy, return `permissions`.**

```js
export const getPost = async (viewer, postId) => {
  const post = await postRepo.findById(postId);
  if (!post || !postPolicy.canView(viewer, post)) throw new NotFoundError("Post"); // 404, not 403
  return { post, permissions: postPolicy.permissionsFor(viewer, post) };
};
```

| Situation | Status code |
| :--- | :--- |
| Viewer may not see the record | `404` (don't confirm it exists) |
| Viewer can see it but may not do this action | `403` |
| Action not allowed from the current status | `409` |

Write a table-driven unit test for every policy file (`tests/unit/<module>Policy.test.js`); policies are the highest-value tests.

---

## Full Request Lifecycle — What Happens at Runtime

Here is exactly what happens when a client sends `POST /api/v1/categories`:

```
Client sends POST /api/v1/categories { "name": "  Electronics  " }
       │
       ▼
  1. Express matches route → POST /api/v1/categories
       │
       ▼
  2. pinoHttp middleware logs the incoming request
       │
       ▼
  3. express.json() parses the JSON body into req.body
       │
       ▼
  4. validate({ body: createCategorySchema }) runs
       │
       ├─ Zod parses req.body against the schema
       ├─ .trim() cleans "  Electronics  " → "Electronics"
       ├─ All rules pass
       └─ req.body is replaced with the clean, parsed data
       │
       ▼
  5. createCategory controller runs
       │
       └─ Calls categoryService.createCategory(req.body)
              │
              └─ Calls categoryRepository.create(data)
                     │
                     └─ prisma.category.create({ data })
                            │
                            └─ INSERT INTO categories ... → returns new row
       │
       ▼
  6. Controller sends res.status(201).json({ status: "success", data: category })
       │
       ▼
  7. pinoHttp logs the outgoing response (201, duration)
       │
       ▼
  Client receives 201 Created
```

### When Something Goes Wrong

| Failure Point | What Happens | Client Sees |
| :--- | :--- | :--- |
| **Step 4** — Zod rejects input | `ValidationError` → `next(err)` → global handler | `400` with field-level errors |
| **Step 5** — Service throws `NotFoundError` | `next(err)` → global handler | `404 { message: "Category not found" }` |
| **Step 5** — Prisma `P2002` unique violation | Global handler normalises to `AppError(409)` | `409 { message: "Duplicate value: name already exists" }` |
| **Step 5** — Unexpected bug (`TypeError`, etc.) | Express 5 catches rejected promise → global handler | `500 { message: "Something went wrong on our end!" }` (prod) |

Every error is logged by Pino — operational errors at `warn` level, server errors at `error` level.

---

## Checklist — Adding a New Endpoint

Use this every time you add a new resource or endpoint:

- [ ] **Model** — Add/update model in `prisma/schema.prisma`
- [ ] **Migrate** — Run `npm run prisma:migrate` and review the generated SQL
- [ ] **Repository** — Create `src/repositories/<resource>.js`
- [ ] **Service** — Create `src/services/<resource>.js` (throw `AppError`/`NotFoundError`; take `viewer` first for protected resources)
- [ ] **Policy** — For protected resources, create `src/policies/<resource>.js` and add any status machine to `policies/transitions.js`
- [ ] **Validator** — Create `src/validations/<resource>Validator.js` (Zod schemas; reuse `validations/common.js`)
- [ ] **Controller** — Create `src/controllers/<resource>.js` (thin, no `try/catch`, passes `req.user` as `viewer`)
- [ ] **Route** — Create `src/routes/<resource>.js` (wire `verifyAuth` / `allowedTo` / `requireAdminRole` + `validate()` + controller)
- [ ] **Register** — Import and mount the router under `/api/v1` in `src/app.js`
- [ ] **Swagger** — Create `docs/yaml/<resource>.yaml` for API documentation
- [ ] **Test** — Add `tests/unit/<resource>Policy.test.js`, `<resource>Service.test.js`, `<resource>Routes.test.js` (and integration tests where needed)

---

## File Map — Where Everything Lives

```
Shatably/
├── prisma/
│   └── schema.prisma              ← database models (Step 1)
├── src/
│   ├── config/
│   │   ├── DBconnection.js        ← Prisma singleton + connect/disconnect
│   │   └── Swagger.js             ← Swagger/OpenAPI config
│   ├── repositories/
│   │   └── categories.js          ← database queries (Step 2)
│   ├── services/
│   │   └── categories.js          ← business logic (Step 3)
│   ├── policies/
│   │   ├── transitions.js         ← every status machine, defined once (Step 9)
│   │   └── <module>.js            ← pure permission rules (Step 9)
│   ├── validations/
│   │   └── categoryValidator.js   ← Zod schemas (Step 4)
│   ├── controllers/
│   │   └── categories.js          ← HTTP handlers (Step 5)
│   ├── routes/
│   │   └── categories.js          ← Express routes (Step 6)
│   ├── middlewares/
│   │   ├── authMiddleware.js      ← verifyAuth, allowedTo, requireAdminRole (Step 9)
│   │   ├── validatorMiddleware.js  ← reusable Zod validation factory
│   │   └── errorHandlingMiddleware.js ← global error handler
│   ├── utils/
│   │   ├── customError.js         ← AppError, ValidationError, NotFoundError
│   │   └── logger.js              ← Pino logger
│   ├── app.js                     ← Express app setup (Step 7)
│   └── server.js                  ← Server startup + DB connect
└── docs/
    └── yaml/
        └── categories.yaml        ← Swagger docs (Step 8)
```
