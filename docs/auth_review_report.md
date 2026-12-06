# Auth Endpoints, Validation & Logger Audit Report

**Scope reviewed:** `/api/v1/auth/*` (`src/routes/auth.js`, `src/controllers/auth.js`, `src/services/auth.js`, `src/repositories/auth.js`), `src/validations/authValidator.js`, `src/middlewares/authMiddleware.js`, `src/middlewares/validatorMiddleware.js`, `src/middlewares/errorHandlingMiddleware.js`, `src/utils/logger.js`, `src/utils/token.js`, `src/app.js`, `prisma/schema.prisma`, and `package.json`.

---

## 1. Summary of Findings & Fixes

| # | Area | Severity | Issue Found | Fix Applied |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **JWT & RBAC** | Critical | `issueSession` signed `{ sub: user.u_id }` without `role`, leaving `req.user.role` always `undefined` in `verifyAuth` and breaking `allowedTo()`. `findRefreshTokenByHash` also omitted `admin`/`client`/`provider` relations. | Added `resolveUserRole()` in `src/services/auth.js`, included `{ admin, client, provider }` in `findRefreshTokenByHash`, and signed `{ sub: user.u_id, role }` in `signAccessToken`. |
| 2 | **Refresh Session Security** | High | `refreshSession` did not check `stored.user.status !== 'ACTIVE'` (allowing banned/suspended accounts to keep refreshing) and performed non-atomic rotation outside a transaction (race condition on concurrent refreshes). | Added `ACTIVE` status enforcement (revokes all tokens + `403`) and atomic `rotateRefreshToken()` in `src/repositories/auth.js` using `prisma.$transaction` + `revoked_at: null` guard. |
| 3 | **Controller Cookie Safety** | Medium | `refresh` left stale `accessToken`/`refreshToken` cookies in the browser on `401`/`403`, and `refresh`/`logout` accessed `req.cookies.refreshToken` without optional chaining. | Updated `src/controllers/auth.js` to use `req.cookies?.refreshToken` and clear both auth cookies if `refresh` throws. |
| 4 | **Logger Redaction** | Critical | `pino-http` logged raw `res.headers['set-cookie']` (exposing plaintext `accessToken` and `refreshToken` on signup/login/refresh), and `*.password` missed top-level keys. | Added `'res.headers["set-cookie"]'` plus top-level and nested credential keys (`password`, `token`, `refreshToken`, `accessToken`, `resetUrl`) to `redact.paths` in `src/utils/logger.js`. |
| 5 | **HTTP & Auth Audit Logging** | High | `src/services/auth.js` emitted zero audit logs for security events (failed login, token reuse, password reset), and `pino-http` logged 4xx/5xx completions at `info` level. | Added `logger.child({ layer: 'service', module: 'auth' })` logs in `src/services/auth.js` (IDs/reasons only, no secrets) and `customLogLevel` (`5xx`→`error`, `4xx`→`warn`) in `src/app.js`. |
| 6 | **Zod Validation Edge Cases** | Medium | In `authValidator.js`, `z.coerce.number()` coerced `hourly_rate: true` → `1`, and `z.coerce.date()` coerced `found_at: null` → `1970-01-01`. | Replaced with strict `z.preprocess` guards rejecting booleans, `null`, and empty strings cleanly. |
| 7 | **Prisma `P2002` & Env Loading** | Low | `P2002` error normalizer checked only `err.meta?.target`; `start`/`dev` scripts in `package.json` did not load `.env`. | Added Prisma 7 driver-adapter fallback (`err.meta?.driverAdapterError?.cause?.constraint?.fields`) in `errorHandlingMiddleware.js`, and `--env-file-if-exists=.env` in `package.json`. |

---

## 2. Endpoint-by-Endpoint Alignment Check

All routes are mounted at `/api/v1/auth` in `src/app.js`:

| Endpoint | Validation (`authValidator.js`) | Controller & Cookies | Service Logic | Logger Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `POST /signup/client` | `clientSignupSchema` (`req.body`) | Sets `accessToken` + `refreshToken` `HttpOnly` cookies; `201` | Hashes password (`argon2id`), checks duplicate email/phone (`409`), creates user + client, issues JWT with `role: 'client'` | Logs `User signed up` (`userId`, `role`); `set-cookie` redacted |
| `POST /signup/provider` | `providerSignupSchema` (`discriminatedUnion` on `provider_type`) | Sets `accessToken` + `refreshToken` `HttpOnly` cookies; `201` | Validates `worker` vs `contracting_company` fields, creates provider + trades, issues JWT with `role: 'provider'` | Logs `User signed up` (`userId`, `providerType`); `set-cookie` redacted |
| `POST /login` | `loginSchema` (`req.body`) | Sets `accessToken` + `refreshToken` `HttpOnly` cookies; `200` | Verifies `argon2` hash (`401`), checks `status === 'ACTIVE'` (`403`), issues JWT with resolved `role` | Logs `Login failed` (`warn`) or `User logged in` (`info`); never logs password |
| `POST /refresh` | Cookie presence checked (`401` if missing) | Rotates cookies; clears stale cookies on failure | Checks unknown/reused/expired/inactive status, atomically rotates token via `rotateRefreshToken` | Logs reuse detection (`warn`, revokes all user tokens) or `debug` on refresh |
| `POST /logout` | Cookie optional (idempotent) | Clears `accessToken` + `refreshToken` cookies; `204` | Revokes stored refresh token if active | Logs `User logged out` (`userId`) |
| `POST /request-password-reset` | `requestPasswordResetSchema` (`email` trimmed + lowercased) | Returns generic `200` (prevents email enumeration) | Generates 32-byte token, saves SHA-256 hash (`15m` TTL), emails reset URL via Nodemailer | Logs `Password reset email sent` (`userId`); SMTP errors logged at `error` |
| `POST /reset-password` | `resetPasswordSchema` (`token` + `password`) | Returns `200` | Validates hash, `used_at`, expiry (`400`), hashes new password, marks used & revokes all sessions | Logs `Invalid or expired password reset token` (`warn`) or completion (`info`) |

---

## 3. Middleware & Schema Compatibility Check

- **Express 5 + Zod v4 (`validatorMiddleware.js`):**
  - Uses `safeParseAsync`, `result.error.issues`, and `Object.defineProperty` for Express 5's read-only `req.query`.
  - Passes `ValidationError` to `next(err)` → handled by `errorHandlingMiddleware.js` (`400`, logged via `req.log.warn`).
- **Auth Guards (`authMiddleware.js`):**
  - `verifyAuth` reads `req.cookies?.accessToken`, verifies JWT signature/expiry, and populates `req.user = { u_id, role }`.
  - `allowedTo(...allowedRoles)` checks `req.user.role`, now properly populated by `signup*`, `login`, and `refreshSession`.
- **Prisma Schema (`prisma/schema.prisma`):**
  - `User.status` (`UserStatus`), `RefreshToken`, and `PasswordResetToken` align with queries in `src/repositories/auth.js`.

---

## 4. Verification Performed

1. **Prisma Schema:** `npx prisma validate` passed (`The schema at prisma\schema.prisma is valid 🚀`).
2. **Syntax Checks:** `node --check` passed on `src/app.js`, `src/utils/logger.js`, `src/repositories/auth.js`, `src/services/auth.js`, `src/controllers/auth.js`, `src/validations/authValidator.js`, and `src/middlewares/errorHandlingMiddleware.js`.
3. **Validator Edge Cases:** Verified `providerSignupSchema` rejects `hourly_rate: true` and `found_at: null`, while coercing valid string numbers (`"150.5"` → `150.5`) and date strings (`"2020-01-15"` → `Date`).
4. **RBAC Flow:** Verified `signAccessToken({ sub, role: 'provider' })` + `verifyAuth` + `allowedTo('provider')` passes and `allowedTo('admin')` returns `403`.
5. **Logger Redaction:** Verified Pino redacts `req.headers.cookie`, `res.headers["set-cookie"]`, `password`, and nested `token` / `refreshToken` to `[REDACTED]`.

---

## 5. Remaining Recommendations (Next Steps)

1. **Swagger OpenAPI Docs:** Create `docs/yaml/auth.yaml` documenting all 7 `/api/v1/auth/*` endpoints (matching `docs/request_lifecycle.md`) — `docs/yaml/` is currently empty.
2. **Automated Endpoint Tests:** Add unit + `supertest` integration tests in `tests/` covering auth flows, error responses, cookie attributes, and OpenAPI schema checks before frontend handoff.
