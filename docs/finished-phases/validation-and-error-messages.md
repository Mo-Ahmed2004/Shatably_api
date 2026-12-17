# Validation Bounds & Frontend Error Message Hardening

> **Validation Guide:** [docs/technologies/zod_validation_guide.md](../technologies/zod_validation_guide.md)  
> **Error Handling Guide:** [docs/technologies/express_error_handling_guide.md](../technologies/express_error_handling_guide.md)  
> **Shared Primitives:** [src/validations/common.js](../../src/validations/common.js)

This document summarizes the validation review and hardening pass completed across all Zod schemas, domain constants, and the global error handler to ensure realistic price/numeric bounds, safe coercion, and descriptive frontend-facing error messages.

---

## 1. Price & Numeric Bounds Implemented

Defined centrally in `PRICE_LIMITS` and `PAGINATION` inside [src/utils/constants.js](../../src/utils/constants.js):

| Field | Scope | Min | Max | Error Messages |
| :--- | :--- | :---: | :---: | :--- |
| `hourly_rate` | Worker signup & profile update | `100 EGP` | `10,000 EGP` | `Hourly rate must be at least 100 EGP` / `Hourly rate must be at most 10,000 EGP` |
| `budget` | Job post create & update (optional) | `500 EGP` | `500,000 EGP` | `Budget must be at least 500 EGP` / `Budget must be at most 500,000 EGP` |
| `bid` | Application create & update | `500 EGP` | `500,000 EGP` | `Bid must be at least 500 EGP` / `Bid must be at most 500,000 EGP` |
| `milestones[].amount` | Application milestones | `> 0` | `500,000 EGP` | `Milestone amount must be greater than 0` / `Milestone amount must be at most 500,000 EGP` |
| `minBudget` / `maxBudget` | `GET /posts` query filters | `0` / `> 0` | `500,000 EGP` | `minBudget cannot be negative`, `maxBudget must be greater than 0`, `... must be at most 500,000 EGP`, `maxBudget must be greater than or equal to minBudget` |
| `maxHourlyRate` | `GET /providers` query filter | `> 0` | `10,000 EGP` | `maxHourlyRate must be greater than 0` / `maxHourlyRate must be at most 10,000 EGP` |
| `minRating` | `GET /providers` query filter | `0` | `5` | `minRating must be a number` / `minRating must be between 0 and 5` |
| `page` | All paginated endpoints | `1` | `10,000` | `page must be a whole number` / `page must be at least 1` / `page must be at most 10000` |
| `limit` | All paginated & chat message endpoints | `1` | `100` | `limit must be a whole number` / `limit must be at least 1` / `limit must be at most 100` |

---

## 2. Validation & Coercion Fixes

### 2.1 Descriptive Required & Type Messages (`src/validations/common.js`)
- Previously, omitting any required string field (`fname`, `lname`, `email`, `phone_num`, `city`, `password`, etc.) failed Zod v4's base `z.string()` check before `.min(1)`, returning `"Invalid input: expected string, received undefined"`.
- Added custom `{ error }` handlers on `emailField`, `passwordField`, `phoneField`, `requiredText`, `optionalText`, `tradesField`, `hourlyRateField`, and `positiveMoney` so missing fields return `"<Field> is required"` and wrong types return human-readable messages.
- Added `enumField(values, label)` so every enum validator consistently returns `"<field> must be one of: ..."` instead of raw Zod pipe-separated output.

### 2.2 Safe Numeric Coercion (`parseNumberInput`)
- Replaced bare `z.coerce.number()` with `parseNumberInput(emptyAsUndefined)` in [src/validations/common.js](../../src/validations/common.js) so:
  - Empty strings (`""`) on optional multipart/query fields (`budget`, `minBudget`, `maxBudget`, `minRating`, `maxHourlyRate`, `page`, `limit`) are treated as omitted (`undefined`) instead of silently coercing to `0`.
  - Booleans (`true`/`false`) are not silently coerced to `1`/`0`.

### 2.3 Domain Validator Updates
- [src/validations/authValidator.js](../../src/validations/authValidator.js): Added custom missing/type messages for `loginSchema.password`, `resetPasswordSchema.token`, and `changePasswordSchema.oldPassword`.
- [src/validations/userValidator.js](../../src/validations/userValidator.js): Added custom enum messages for `listUsersQuery.role` and `listUsersQuery.status`.
- [src/validations/providerValidator.js](../../src/validations/providerValidator.js): Added custom messages for `trade`, `type`, `doc_status`, `minRating`, and `maxHourlyRate` (capped at `10,000 EGP`).
- [src/validations/postValidator.js](../../src/validations/postValidator.js): Enforced `500–500,000 EGP` on `budget` (with blank-string-as-omitted), capped `minBudget`/`maxBudget`, added custom messages for `status` and `trades[].count`, and aligned the cross-field message to `"maxBudget must be greater than or equal to minBudget"`.
- [src/validations/applicationValidator.js](../../src/validations/applicationValidator.js): Enforced `500–500,000 EGP` on `bid`, capped `milestones[].amount` at `500,000 EGP`, added a custom missing message for `milestones`, and fixed `startOfToday()` to use UTC midnight so `"today"` (`YYYY-MM-DD`) is never rejected due to server timezone drift.
- [src/validations/reviewValidator.js](../../src/validations/reviewValidator.js): Returns `"Rating is required"` when `rating` is omitted and `"Rating must be a number"` for non-numeric input.
- [src/validations/chatValidator.js](../../src/validations/chatValidator.js): Added custom number/integer messages on `listMessagesQuery.limit`.

---

## 3. Global Error Middleware Hardening

Updated [src/middlewares/errorHandlingMiddleware.js](../../src/middlewares/errorHandlingMiddleware.js):
- Added Prisma `P2000` (value too long) → `400` `"One of the provided values is too long"`.
- Added Prisma `P2020` (value out of range) → `400` `"One of the provided values is out of the allowed range"`.
- Replaced internal DB jargon in `handlePrismaValidationError` with `"Invalid request data — please check your input values"`.

---

## 4. Verification

- Updated and expanded unit tests in:
  - [tests/unit/applicationValidator.test.js](../../tests/unit/applicationValidator.test.js)
  - [tests/unit/authValidator.test.js](../../tests/unit/authValidator.test.js)
  - [tests/unit/postValidator.test.js](../../tests/unit/postValidator.test.js)
  - [tests/unit/providerValidator.test.js](../../tests/unit/providerValidator.test.js)
  - [tests/unit/reviewValidator.test.js](../../tests/unit/reviewValidator.test.js)
- Full unit test suite (`npm test`): **590 / 590 passing** (0 failures).
