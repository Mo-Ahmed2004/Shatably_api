# Cookie-Based Authentication Guide (Argon2 + JWT + HttpOnly Cookies)

This guide explains how to implement **hybrid authentication** in Shatably's Express 5 + Prisma 7 backend using:

- **Argon2 (`argon2id`)** for password hashing
- **JWT (Access Token)** for fast, stateless API authentication
- **PostgreSQL `refresh_tokens` table + `HttpOnly` Cookie** for stateful, revocable sessions

---

## 1. What Is Hybrid Authentication?

Pure JWT and pure server-side sessions each have a weakness:

| Approach | Strength | Weakness |
| :--- | :--- | :--- |
| **Pure Stateless JWT** | Zero DB queries per request | Cannot revoke a stolen token until it expires |
| **Pure DB Sessions** | Instant revocation / logout everywhere | Hits the database on **every single API request** |
| **Hybrid (Both)** | **Fast API requests + instant revocation** | Slightly more setup (handled once in auth module) |

### How Hybrid Auth Works

1. **Access Token (JWT, short-lived — e.g. 15 minutes):**
   - Stored in an `HttpOnly` cookie and sent automatically with API requests.
   - Verified in memory with `jwt.verify()` — **no database query** on protected routes.
2. **Refresh Token (opaque random string, long-lived — e.g. 7 days):**
   - Stored in an **`HttpOnly` cookie** (JavaScript in the browser cannot read it, protecting against XSS).
   - Its **SHA-256 hash** is stored in the `refresh_tokens` PostgreSQL table.
   - Read by the backend on `/api/v1/auth/refresh` and `/api/v1/auth/logout`.
   - Can be revoked immediately on logout, password change, or suspicious reuse.

```
Login ──► Returns { status: 'success' } + Sets accessToken and refreshToken cookies
                │                                    │
                ▼ (every API call)                   ▼ (when accessToken expires)
       accessToken cookie                    POST /api/v1/auth/refresh
   Verified in memory (fast!)              Checked in DB + rotated ──► New pair issued
```

---

## 2. Packages & Installation

```bash
npm install argon2 cookie-parser jsonwebtoken
```

| Package | Purpose |
| :--- | :--- |
| `argon2` | Password hashing using `argon2id` (memory-hard; winner of the Password Hashing Competition) |
| `cookie-parser` | Parses `Cookie` headers into `req.cookies` so we can read both `HttpOnly` tokens |
| `jsonwebtoken` | Signs and verifies short-lived access JWTs |
| `node:crypto` *(built-in)* | Generates random refresh tokens and hashes them with SHA-256 before DB storage |

### Environment Variables (`.env`)

Add these to `.env` (and placeholders to `.env.example`):

```env
JWT_ACCESS_SECRET="replace-with-a-long-random-64-char-secret"
JWT_ACCESS_EXPIRES_IN="15m"
REFRESH_TOKEN_EXPIRES_DAYS=7
```

---

## 3. Database Schema (`refresh_tokens`)

The `RefreshToken` model in `prisma/schema.prisma` stores active and revoked sessions:

```prisma
model RefreshToken {
  id         String    @id @default(uuid()) @db.Uuid
  user_id    String    @db.Uuid
  token_hash String    @unique
  expires_at DateTime
  revoked_at DateTime?
  ip_address String?
  created_at DateTime  @default(now())

  user User @relation(fields: [user_id], references: [u_id], onDelete: Cascade)

  @@index([user_id])
  @@map("refresh_tokens")
}
```

**Why these columns matter:**
- **`token_hash` (never the raw token):** If the database is ever leaked, attackers still cannot forge cookies because SHA-256 is one-way.
- **`revoked_at`:** Enables **token rotation** and **reuse detection** — if a stolen old token is replayed after rotation, `revoked_at` is already set, so we revoke all sessions for that user.
- **`ip_address`:** Tracks where the session was created or refreshed for security auditing.
- **`onDelete: Cascade`:** Deleting a user automatically cleans up all their refresh tokens.

Apply the migration when ready:

```bash
npm run prisma:migrate
```

---

## 4. App Middleware Setup (`src/app.js`)

Register `cookieParser()` **before** your routes in `src/app.js`:

```js
import cookieParser from 'cookie-parser';

// ─── Global Middleware ────────────────────────────────────────────────────────
app.use(pinoHttp({ logger }));
app.use(express.json());
app.use(cookieParser());         // Populates req.cookies
```

> **CORS Note:** For a frontend on a different origin, configure CORS with the exact frontend origin and `credentials: true`, and send requests with credentials enabled. The current cookie policy is `sameSite: 'strict'`; if the frontend and backend are cross-site (not merely different origins), use `sameSite: 'none'` and HTTPS (`secure: true`) in production.

---

## 5. Security Utilities

### 5.1 — Password Hashing (`src/utils/password.js`)

```js
import argon2 from 'argon2';

// argon2id resists both GPU cracking and side-channel attacks
const ARGON_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MiB
  timeCost: 3,       // 3 iterations
  parallelism: 1,
};

export const hashPassword = async (plainPassword) => {
  return argon2.hash(plainPassword, ARGON_OPTIONS);
};

export const verifyPassword = async (hashedPassword, plainPassword) => {
  return argon2.verify(hashedPassword, plainPassword);
};
```

> Never compare passwords with `===`, and never log `plainPassword` or `hashedPassword`.

---

### 5.2 — Token & Cookie Helpers (`src/utils/token.js`)

```js
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const REFRESH_COOKIE_NAME = 'refreshToken';
const ACCESS_COOKIE_NAME = 'accessToken';
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/api/v1',
};

export const signAccessToken = (payload) => {
  return jwt.sign(payload, process.env.JWT_ACCESS_SECRET, {
    expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
  });
};

export const verifyAccessToken = (token) => {
  return jwt.verify(token, process.env.JWT_ACCESS_SECRET);
};

export const hashToken = (rawToken) => {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
};

export const generateRefreshToken = () => {
  const rawToken = crypto.randomBytes(64).toString('hex');
  const tokenHash = hashToken(rawToken);
  const days = Number(process.env.REFRESH_TOKEN_EXPIRES_DAYS || 7);
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  return { rawToken, tokenHash, expiresAt };
};

export const setRefreshCookie = (res, rawToken, expiresAt) => {
  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    ...COOKIE_OPTIONS,
    expires: expiresAt,
  });
};

export const clearRefreshCookie = (res) => {
  res.clearCookie(REFRESH_COOKIE_NAME, COOKIE_OPTIONS);
};

export const setAccessCookie = (res, accessToken) => {
  const { exp } = jwt.decode(accessToken) || {};
  if (!Number.isFinite(exp)) throw new Error('Access token must include an expiration');

  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    ...COOKIE_OPTIONS,
    maxAge: Math.max(0, exp * 1000 - Date.now()),
  });
};

export const clearAccessCookie = (res) => {
  res.clearCookie(ACCESS_COOKIE_NAME, COOKIE_OPTIONS);
};
```

Both cookies use `path: '/api/v1'`, matching the API mount in `src/app.js`. This lets the access cookie reach protected API routes and ensures each cookie is cleared with the same options used to set it.

---

## 6. MVC Implementation Example

### 6.1 — Repository (`src/repositories/auth.js`)

```js
import prisma from '../config/DBconnection.js';

export const findUserByEmail = (email) => {
  return prisma.user.findUnique({
    where: { email },
    include: { admin: true, client: true, provider: true },
  });
};

export const createRefreshToken = (data) => {
  return prisma.refreshToken.create({ data });
};

export const findRefreshTokenByHash = (token_hash) => {
  return prisma.refreshToken.findUnique({
    where: { token_hash },
    include: { user: true },
  });
};

export const revokeRefreshToken = (id) => {
  return prisma.refreshToken.update({
    where: { id },
    data: { revoked_at: new Date() },
  });
};

export const revokeAllUserTokens = (user_id) => {
  return prisma.refreshToken.updateMany({
    where: { user_id, revoked_at: null },
    data: { revoked_at: new Date() },
  });
};
```

---

### 6.2 — Service (`src/services/auth.js`)

```js
import * as authRepo from '../repositories/auth.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import {
  signAccessToken,
  generateRefreshToken,
  hashToken,
} from '../utils/token.js';
import { AppError } from '../utils/customError.js';

const issueSession = async (user, ip = null) => {
  const accessToken = signAccessToken({ sub: user.u_id });
  const { rawToken, tokenHash, expiresAt } = generateRefreshToken();

  await authRepo.createRefreshToken({
    user_id: user.u_id,
    token_hash: tokenHash,
    expires_at: expiresAt,
    ip_address: ip,
  });

  return { accessToken, rawToken, expiresAt };
};

export const login = async ({ email, password }, ip) => {
  const user = await authRepo.findUserByEmail(email);
  if (!user) throw new AppError('Invalid email or password', 401);

  const valid = await verifyPassword(user.password, password);
  if (!valid) throw new AppError('Invalid email or password', 401);

  if (user.account_status !== 'ACTIVE') {
    throw new AppError('Account is not active', 403);
  }

  return issueSession(user, ip);
};

export const refreshSession = async (rawToken, ip) => {
  if (!rawToken) throw new AppError('Refresh token missing', 401);

  const tokenHash = hashToken(rawToken);
  const stored = await authRepo.findRefreshTokenByHash(tokenHash);

  if (!stored) throw new AppError('Invalid refresh token', 401);

  // Reuse detection: someone replayed an already-rotated token!
  if (stored.revoked_at) {
    await authRepo.revokeAllUserTokens(stored.user_id);
    throw new AppError('Refresh token reuse detected — please log in again', 401);
  }

  if (stored.expires_at < new Date()) {
    throw new AppError('Refresh token expired', 401);
  }

  // Rotate: issue a new token pair and mark the old one revoked
  const nextSession = await issueSession(stored.user, ip);
  await authRepo.revokeRefreshToken(stored.id);

  return nextSession;
};

export const logout = async (rawToken) => {
  if (!rawToken) return;
  const stored = await authRepo.findRefreshTokenByHash(hashToken(rawToken));
  if (stored && !stored.revoked_at) {
    await authRepo.revokeRefreshToken(stored.id);
  }
};
```

---

### 6.3 — Controller (`src/controllers/auth.js`)

```js
import * as authService from '../services/auth.js';
import {
  setAccessCookie,
  setRefreshCookie,
  clearAccessCookie,
  clearRefreshCookie,
} from '../utils/token.js';

export const login = async (req, res) => {
  const { accessToken, rawToken, expiresAt } = await authService.login(req.body, req.ip);

  setAccessCookie(res, accessToken);
  setRefreshCookie(res, rawToken, expiresAt);
  res.json({ status: 'success' });
};

export const refresh = async (req, res) => {
  const { accessToken, rawToken, expiresAt } = await authService.refreshSession(
    req.cookies.refreshToken,
    req.ip
  );

  setAccessCookie(res, accessToken);
  setRefreshCookie(res, rawToken, expiresAt);
  res.json({ status: 'success' });
};

export const logout = async (req, res) => {
  await authService.logout(req.cookies.refreshToken);
  clearAccessCookie(res);
  clearRefreshCookie(res);
  res.status(204).send();
};
```

---

### 6.4 — Auth Middleware (`src/middlewares/authMiddleware.js`)

Protect any route using `authenticate`:

```js
import { verifyAccessToken } from '../utils/token.js';
import { AppError } from '../utils/customError.js';

export const authenticate = (req, res, next) => {
  const token = req.cookies?.accessToken;
  if (!token) {
    return next(new AppError('Authentication required', 401));
  }

  let decoded;
  try {
    decoded = verifyAccessToken(token);
  } catch {
    return next(new AppError('Invalid or expired access token', 401));
  }

  req.user = { u_id: decoded.sub };
  return next();
};
```

> Tip: You can also normalise `JsonWebTokenError` and `TokenExpiredError` in `errorHandlingMiddleware.js` if you ever verify tokens elsewhere.

---

### 6.5 — Routes (`src/routes/auth.js`)

```js
import { Router } from 'express';
import validate from '../middlewares/validatorMiddleware.js';
import { loginSchema } from '../validations/authValidator.js';
import { login, refresh, logout } from '../controllers/auth.js';

const router = Router();

router.post('/login', validate({ body: loginSchema }), login);
router.post('/refresh', refresh);
router.post('/logout', logout);

export default router;
```

---

## 7. Security Checklist

- [ ] `cookieParser()` registered before routes in `src/app.js`
- [ ] Passwords hashed with `argon2id` (`hashPassword`) — never stored or logged in plaintext
- [ ] Access tokens short-lived (`15m`) and stored in an `HttpOnly` cookie
- [ ] Refresh tokens random (`crypto.randomBytes(64)`), stored **only as SHA-256 hashes** in `refresh_tokens`
- [ ] Both cookies use `httpOnly: true`, `sameSite: 'strict'`, `secure: true` in production, and `path: '/api/v1'`
- [ ] Refresh token rotation + reuse detection enabled in `authService.refreshSession`
- [ ] `JWT_ACCESS_SECRET` kept in `.env` (never committed)
