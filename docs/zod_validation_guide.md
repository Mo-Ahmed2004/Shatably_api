# Zod Validation Guide for Express

---

## 1. Why a Validation Layer Is Important

Every web API receives data it did not create — URL parameters, request bodies, query strings, headers. That data can be:

- **Missing** — a required field was not sent.
- **Wrong type** — a string arrives where a number is expected.
- **Out of range** — an age of `-5` or `9999`.
- **Malformed** — an email without `@`, a date that is not a date.
- **Malicious** — intentionally crafted to break logic or leak data.

Without a validation layer you have two bad options:

| Without Validation | What Goes Wrong |
| :--- | :--- |
| Pass raw input straight to your database | SQL injection, type-cast crashes, corrupt data stored |
| Write manual `if` checks inside controllers | Controllers become huge, inconsistent, and hard to test |

### Where Validation Sits in MVC

```
Request → Router → [ Validation Middleware ] → Controller → Service → Repository → DB
```

Validation middleware runs **before** the controller. If the data is invalid, it throws a `ValidationError` and the controller never executes. The global error handler catches the error, logs it, and sends a consistent 400 response.

### Why Zod Specifically

Zod is a **TypeScript-first schema declaration and validation library** that works equally well in plain JavaScript.

**Key advantages:**

| Feature | What It Means |
| :--- | :--- |
| **Schema = single source of truth** | You describe the shape once; Zod validates and infers types from the same definition |
| **Detailed error messages** | Each field reports exactly what failed and why (not just "invalid input") |
| **Composable schemas** | Schemas can extend, merge, pick, and omit from each other, like LEGO bricks |
| **Transform on parse** | Strip unknown fields, coerce strings to numbers, trim whitespace — all inside the schema |
| **Zero dependencies** | Tiny bundle, no runtime surprises |

---

## 2. Installation

```bash
npm install zod
```

Zod has no peer dependencies and no dev-only flag — it runs at runtime as part of your validation middleware.

### Where Validation Files Live

```
src/
├── middlewares/
│   └── validatorMiddleware.js    ← reusable middleware factory (already created)
└── validations/
    └── productValidator.js       ← one file per resource
```

- **`src/validations/`** — holds your Zod schema definitions (one file per resource: `userValidator.js`, `productValidator.js`, etc.).
- **`src/middlewares/validatorMiddleware.js`** — a single reusable middleware factory that runs any Zod schema against `req.body`, `req.params`, and/or `req.query` in one call.

---

## 3. How It All Connects — Product API Example

This example builds a small **Product API** (create, update, get) to show how Zod integrates with the validation middleware, the global error handler, and the full MVC stack.

### 3.1 — The Schema

**`src/validations/productValidator.js`**

```js
import { z } from "zod";

// --- Field-level building blocks ---

const nameField = z
  .string({ error: "Name is required" })
  .min(2, "Name must be at least 2 characters")
  .max(100, "Name must be at most 100 characters")
  .trim();

const priceField = z
  .number({ error: "Price is required" })
  .positive("Price must be a positive number");

const categoryField = z.enum(["electronics", "clothing", "food", "other"], {
  error: "Category must be one of: electronics, clothing, food, other",
});

const stockField = z
  .number()
  .int("Stock must be a whole number")
  .min(0, "Stock cannot be negative")
  .default(0); // optional — defaults to 0 if omitted

// --- Composed schemas ---

// Used when creating a product (all required fields)
export const createProductSchema = z.object({
  name: nameField,
  price: priceField,
  category: categoryField,
  stock: stockField,
});

// Used when updating a product (all fields optional — send only what changes)
export const updateProductSchema = createProductSchema.partial();

// Used to validate :id in the URL — must be a positive integer string
export const productIdSchema = z.object({
  id: z
    .string()
    .regex(/^\d+$/, "ID must be a positive integer")
    .transform(Number), // convert "42" → 42 after validation
});
```

**What each piece does:**

| Piece | Purpose |
| :--- | :--- |
| `z.object({})` | Declares an object shape; unknown keys are stripped by default |
| `.min()` / `.max()` | Length or value boundaries |
| `.trim()` | Strips leading/trailing whitespace before storing |
| `.positive()` | Rejects zero and negative numbers |
| `.enum([...])` | Restricts to an exact list of allowed strings |
| `.default(0)` | Makes a field optional and fills in the value when omitted |
| `.partial()` | Makes every field in the schema optional (useful for PATCH routes) |
| `.transform()` | Converts the value after it passes validation (string → number here) |

---

### 3.2 — The Validation Middleware (`validatorMiddleware.js`)

This file already exists in `src/middlewares/`. Here is what it does and how it integrates:

```js
import { ValidationError } from "../utils/customError.js";

const validate = (schemas) => {
  return async (req, res, next) => {
    const fieldErrors = [];

    for (const source of ["params", "query", "body"]) {
      const schema = schemas[source];
      if (!schema) continue;

      const result = await schema.safeParseAsync(req[source]);

      if (!result.success) {
        for (const issue of result.error.issues) {
          fieldErrors.push({
            field: issue.path.join(".") || source,
            message: issue.message,
          });
        }
      } else {
        // Overwrite the source with cleaned/transformed data
        if (source === "query") {
          Object.defineProperty(req, "query", {
            value: result.data,
            writable: true,
            configurable: true,
          });
        } else {
          req[source] = result.data;
        }
      }
    }

    if (fieldErrors.length > 0) {
      return next(new ValidationError(fieldErrors));
    }

    next();
  };
};

export default validate;
```

**Key design decisions:**

| Decision | Why |
| :--- | :--- |
| **Accepts an object `{ body, params, query }`** | Validates all sources in one middleware call — no stacking two separate middlewares |
| **Uses `safeParseAsync`** | Handles both sync and async `.refine()` / `.transform()` without throwing |
| **Uses `result.error.issues`** | Zod v4 removed `.errors`; `.issues` is the correct property |
| **`Object.defineProperty` for query** | Express 5 makes `req.query` read-only; direct assignment would crash |
| **Throws `ValidationError` via `next(err)`** | Never writes to `res` directly — the global error handler is the single place that sends responses |
| **Overwrites `req.body`/`req.params` with `result.data`** | The controller receives trimmed, defaulted, transformed values — never the raw input |

---

### 3.3 — How Errors Flow to the Global Handler

When validation fails, the middleware calls `next(new ValidationError(fieldErrors))`. The global error handler in `errorHandlingMiddleware.js` recognises `ValidationError` as operational and sends a structured response:

**Development response:**
```json
{
  "status": "fail",
  "message": "Validation failed",
  "errors": [
    { "field": "name",     "message": "Name must be at least 2 characters" },
    { "field": "price",    "message": "Price must be a positive number" },
    { "field": "category", "message": "Category must be one of: electronics, clothing, food, other" }
  ],
  "stack": "ValidationError: Validation failed\n    at ..."
}
```

**Production response (same but without `stack`):**
```json
{
  "status": "fail",
  "message": "Validation failed",
  "errors": [
    { "field": "name",     "message": "Name must be at least 2 characters" },
    { "field": "price",    "message": "Price must be a positive number" },
    { "field": "category", "message": "Category must be one of: electronics, clothing, food, other" }
  ]
}
```

Every validation failure is also **logged by Pino** with the request context — no silent rejections.

---

### 3.4 — The Route

**`src/routes/productRoutes.js`**

```js
import { Router } from "express";
import validate from "../middlewares/validatorMiddleware.js";
import {
  createProductSchema,
  updateProductSchema,
  productIdSchema,
} from "../validations/productValidator.js";
import {
  createProduct,
  getProductById,
  updateProduct,
} from "../controllers/productController.js";

const router = Router();

// POST /products  — validate body
router.post("/", validate({ body: createProductSchema }), createProduct);

// GET /products/:id  — validate the URL param
router.get("/:id", validate({ params: productIdSchema }), getProductById);

// PATCH /products/:id  — validate both param AND body in one call
router.patch(
  "/:id",
  validate({ params: productIdSchema, body: updateProductSchema }),
  updateProduct
);

export default router;
```

Notice the `PATCH` route validates **both** `params` and `body` in a single middleware — no stacking.

---

### 3.5 — The Controller

**`src/controllers/productController.js`**

```js
import * as productService from "../services/productService.js";

// POST /products
export const createProduct = async (req, res) => {
  // req.body is already validated and cleaned — safe to use directly
  const product = await productService.createProduct(req.body);
  res.status(201).json({ status: "success", data: product });
};

// GET /products/:id
export const getProductById = async (req, res) => {
  // req.params.id is already a Number (transform ran in the schema)
  const product = await productService.getProductById(req.params.id);
  res.json({ status: "success", data: product });
};

// PATCH /products/:id
export const updateProduct = async (req, res) => {
  const updated = await productService.updateProduct(req.params.id, req.body);
  res.json({ status: "success", data: updated });
};
```

**Why no `try/catch`?**  Express 5 automatically catches rejected promises from `async` handlers and passes them to `next(err)`. The global error handler takes it from there. No wrappers needed.

---

### 3.6 — The Service

**`src/services/productService.js`**

```js
import * as productRepository from "../repositories/productRepository.js";
import { NotFoundError } from "../utils/customError.js";

export const createProduct = async (productData) => {
  // Business rules go here (e.g., check for duplicate name before creating)
  return productRepository.create(productData);
};

export const getProductById = async (id) => {
  const product = await productRepository.findById(id);
  if (!product) throw new NotFoundError("Product");
  return product;
};

export const updateProduct = async (id, updates) => {
  const existing = await productRepository.findById(id);
  if (!existing) throw new NotFoundError("Product");
  return productRepository.update(id, updates);
};
```

The service throws `NotFoundError("Product")` → the global error handler catches it → the client gets `{ status: "fail", message: "Product not found" }` with status 404.

---

### 3.7 — The Repository

**`src/repositories/productRepository.js`**

```js
import prisma from "../config/DBconnection.js";

export const create = async (data) => {
  return prisma.product.create({ data });
};

export const findById = async (id) => {
  return prisma.product.findUnique({ where: { id } });
};

export const update = async (id, data) => {
  return prisma.product.update({ where: { id }, data });
};
```

---

### 3.8 — What a Successful Request Looks Like

**Request:**
```http
POST /products
Content-Type: application/json

{
  "name": "  Wireless Mouse  ",
  "price": 29.99,
  "category": "electronics"
}
```

After `validate({ body: createProductSchema })` runs:
- `req.body.name` becomes `"Wireless Mouse"` (`.trim()` ran)
- `req.body.stock` becomes `0` (`.default(0)` ran — the field was omitted)
- `req.body.price` stays `29.99`

The controller and service see the clean, transformed version — never the raw input.

---

## Summary — How the Pieces Connect

```
Incoming request
       │
       ▼
  Router matches path
       │
       ▼
  validate({ body, params, query }) middleware
       ├─ FAIL → new ValidationError(fieldErrors) → next(err)
       │                                               │
       │         ┌─────────────────────────────────────┘
       │         ▼
       │   Global Error Handler (errorHandlingMiddleware.js)
       │         ├─ Logs via Pino (req.log)
       │         └─ Sends 400 JSON response with field errors
       │
       └─ PASS → req.body/params/query replaced with clean parsed data
                        │
                        ▼
                  Controller (trusts input is clean)
                        │
                        ▼
                    Service (business logic, throws AppError/NotFoundError)
                        │
                        ▼
                  Repository (database via Prisma)
```

| File | Responsibility |
| :--- | :--- |
| `src/validations/productValidator.js` | Declares shape, rules, and transforms |
| `src/middlewares/validatorMiddleware.js` | Runs schemas against request sources, throws `ValidationError` on failure |
| `src/middlewares/errorHandlingMiddleware.js` | Catches all errors, normalises, logs, responds |
| `src/utils/customError.js` | `AppError`, `ValidationError`, `NotFoundError` classes |
| `src/utils/logger.js` | Pino logger instance (dev: pretty, prod: JSON) |
| `src/routes/productRoutes.js` | Plugs schemas + controllers into Express routes |
| `src/controllers/productController.js` | Thin; assumes input is valid; no `try/catch` needed |
| `src/services/productService.js` | Business rules; throws operational errors |
| `src/repositories/productRepository.js` | Database only; never touches request or validation |
