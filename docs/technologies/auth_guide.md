# Cookie-Based Authentication Guide (Argon2 + JWT + HttpOnly Cookies)

This guide explains how authentication works in Shatably's Express 5 + Prisma 7 backend. It covers:

- **Sign up** for clients and for providers (workers and contracting companies)
- **Login, refresh and logout** with hybrid sessions
- **Password reset** by email

It is built on:

- **Argon2 (`argon2id`)** for password hashing
- **JWT (Access Token)** for fast, stateless API authentication
- **PostgreSQL `refresh_tokens` table + `HttpOnly` Cookie** for stateful, revocable sessions
- **PostgreSQL `password_reset_tokens` table + email (Nodemailer)** for one-time password reset links
- **Zod** for request validation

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
   - Can be revoked immediately on logout, password reset, or suspicious reuse.

Both **sign up** and **login** start a session: they set the same two cookies.

```
Sign up / Login ──► Sets accessToken + refreshToken cookies
                │                                    │
                ▼ (every API call)                   ▼ (when accessToken expires)
       accessToken cookie                    POST /api/v1/auth/refresh
   Verified in memory (fast!)              Checked in DB + rotated ──► New pair issued
```

### Endpoint Summary

All routes are mounted under `/api/v1/auth`.

| Method & Path | Body validated by | Purpose | Success |
| :--- | :--- | :--- | :--- |
| `POST /signup/client` | `clientSignupSchema` | Create a client account and log in | `201` + cookies |
| `POST /signup/provider` | `providerSignupSchema` | Create a worker or contracting company account and log in | `201` + cookies |
| `POST /login` | `loginSchema` | Log in with email + password | `200` + cookies |
| `POST /refresh` | — (reads `refreshToken` cookie) | Rotate the session | `200` + new cookies |
| `POST /logout` | — (reads `refreshToken` cookie) | Revoke the session | `204`, cookies cleared |
| `GET /me` | — (access-token auth) | Return the logged-in user's profile and `role` (plus `provider` block or `admin_role`) | `200`, login required |
| `POST /request-password-reset` | `requestPasswordResetSchema` | Email a reset link | `200` (always) |
| `POST /reset-password` | `resetPasswordSchema` | Set a new password using the emailed token | `200` |
| `POST /change-password` | `changePasswordSchema` + access-token auth | Change the authenticated user's password and revoke all refresh sessions | `200`, login required |

---

## 2. Packages & Installation

```bash
npm install argon2 cookie-parser jsonwebtoken nodemailer zod
```

| Package | Purpose |
| :--- | :--- |
| `argon2` | Password hashing using `argon2id` (memory-hard; winner of the Password Hashing Competition) |
| `cookie-parser` | Parses `Cookie` headers into `req.cookies` so we can read both `HttpOnly` tokens |
| `jsonwebtoken` | Signs and verifies short-lived access JWTs |
| `nodemailer` | Sends the password reset email over SMTP |
| `zod` | Validates and cleans request bodies before they reach the controllers |
| `node:crypto` *(built-in)* | Generates random refresh / reset tokens and hashes them with SHA-256 before DB storage |

### Environment Variables (`.env`)

Add these to `.env` (and placeholders to `.env.example`):

```env
# Sessions
JWT_ACCESS_SECRET="replace-with-a-long-random-64-char-secret"
JWT_ACCESS_EXPIRES_IN="15m"
REFRESH_TOKEN_EXPIRES_DAYS=7

# Password reset
CLIENT_URL="http://localhost:5173"          # Frontend base URL used to build the reset link
SMTP_HOST="smtp.example.com"
SMTP_PORT=587                                # 465 switches Nodemailer to implicit TLS
SMTP_USER="your-smtp-user"
SMTP_PASS="your-smtp-pass"
MAIL_FROM="Shatably <no-reply@shatably.com>" # Falls back to SMTP_USER if missing
```

---

## 3. Database Schema

### 3.1 — Account Tables (written by sign up)

Every account has one row in `users`. The account type is decided by which **subtype table** also has a row with the same `u_id`:

| Account | Tables written on sign up |
| :--- | :--- |
| **Client** | `users` → `clients` |
| **Provider — worker** | `users` → `providers` → `provider_trades` (one row per trade) → `workers` |
| **Provider — contracting company** | `users` → `providers` → `provider_trades` (one row per trade) → `contracting_companies` |

Columns that matter for sign up:

| Table | Columns set by the user | Columns set by the server |
| :--- | :--- | :--- |
| `users` | `fname`, `lname`, `email`, `phone_num`, `password` (hashed), `city`, `area`, `street`, `preferred_lang` | `u_id` (uuid), `status` (`ACTIVE`) |
| `providers` | `description` | `doc_status` (`PENDING`), `avg_rating`, `verified_by_admin_id`, `verified_at` |
| `provider_trades` | `trade` (`trade_types` enum) | `provider_id` |
| `workers` | `hourly_rate`, `availability`, `experience` | `provider_id` |
| `contracting_companies` | `name`, `rep_title`, `found_at` | `provider_id` |

`email` and `phone_num` are `@unique` on `users`. Providers are only **workers** or **contracting companies**. Admin accounts are **not** created through sign up: the first super admin is seeded by `prisma/seed.js`, and a super admin creates the others with `POST /admin/admins` (see [the features plan, §3 and §7.11](../implementations/features_implementation_plan.md#3-roles--permission-model)).

### 3.2 — `refresh_tokens`

The `RefreshToken` model stores active and revoked sessions:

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

### 3.3 — `password_reset_tokens`

```prisma
model PasswordResetToken {
  id         String    @id @default(uuid()) @db.Uuid
  user_id    String    @db.Uuid
  token_hash String    @unique
  expires_at DateTime
  used_at    DateTime?
  created_at DateTime  @default(now())

  user User @relation(fields: [user_id], references: [u_id], onDelete: Cascade)

  @@index([user_id])
  @@map("password_reset_tokens")
}
```

**Why these columns matter:**
- **`token_hash`:** Same idea as refresh tokens — only the hash is stored, the raw token only exists in the email link.
- **`expires_at`:** Reset links are valid for **15 minutes**.
- **`used_at`:** Makes each link **single-use**. It is set in the same transaction that changes the password.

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

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/v1/auth', authRouter);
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

`hashToken` is reused for password reset tokens too.

---

### 5.3 — Password Reset Email (`src/utils/email.js`)

```js
import nodemailer from 'nodemailer';
import logger from './logger.js';
import { AppError } from './customError.js';

export const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: Number(process.env.SMTP_PORT) === 465,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

export const sendPasswordResetEmail = async ({ to, name, resetUrl }) => {
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  if (!from) {
    throw new AppError('Email sender is not configured on the server', 500);
  }

  try {
    await transporter.sendMail({
      from,
      to,
      subject: 'Reset your Shatably password',
      text: `Hi ${name || 'there'}, reset your password using this link (valid for 15 minutes): ${resetUrl}`,
      html: `...same message with a "Reset Password" button linking to ${resetUrl}...`,
    });
  } catch (err) {
    logger.error({ err, to }, 'Failed to send password reset email');
    throw new AppError('Failed to send password reset email. Please try again later.', 500);
  }
};
```

> The snippet shortens the email body. See `src/utils/email.js` for the full text and HTML.

---

## 6. Validation (`src/validations/authValidator.js`)

Every route that takes a body runs `validate({ body: schema })` first. On success, `req.body` is replaced with the **cleaned** data (trimmed strings, lowercase email, numbers and dates converted). On failure, the request stops with a `400` listing every bad field.

### 6.1 — Shared Field Rules

```js
import { z } from 'zod';
import { trade_types } from '@prisma/client';

const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email('Please provide a valid email address');

const passwordField = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

const requiredText = (label, max = 100) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);

const optionalText = (label, max = 100) =>
  z.string().trim().max(max, `${label} must be at most ${max} characters`).optional();
```

- **Emails are stored and matched in lowercase**, in every schema, so `Ali@X.com` and `ali@x.com` are the same account.
- **`passwordField` is only used where a password is created** (sign up and reset). Login only checks the password is not empty: enforcing the rules on login would lock out users if the rules ever get stricter, and it would hint at the rules to attackers.

### 6.2 — Login & Password Reset Schemas

```js
export const loginSchema = z.object({
  email: emailField,
  password: z.string().min(1, 'Password is required'),
});

export const requestPasswordResetSchema = z.object({
  email: emailField,
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(1, 'Reset token is required'),
  password: passwordField,
});
```

### 6.3 — Sign Up Schemas

```js
// Fields stored on the `users` table, shared by every account type.
// Unknown keys (e.g. `status`, `u_id`) are stripped by z.object, so a client
// cannot set them.
const userFields = {
  fname: requiredText('First name', 50),
  lname: requiredText('Last name', 50),
  email: emailField,
  phone_num: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{8,15}$/, 'Please provide a valid phone number'),
  password: passwordField,
  city: requiredText('City'),
  area: optionalText('Area'),
  street: optionalText('Street', 200),
  preferred_lang: optionalText('Preferred language', 10),
};

export const clientSignupSchema = z.object(userFields);

// Fields stored on the `providers` table, shared by both provider kinds.
const providerFields = {
  ...userFields,
  description: requiredText('Description', 2000),
  trades: z
    .array(z.enum(Object.values(trade_types)), {
      error: 'Trades must be a list of valid trade types',
    })
    .min(1, 'Select at least one trade')
    .refine((list) => new Set(list).size === list.length, 'Trades must not contain duplicates'),
};

// Worker provider -> `workers` table
const workerProviderSchema = z.object({
  ...providerFields,
  provider_type: z.literal('worker'),
  hourly_rate: z.coerce
    .number({ error: 'Hourly rate must be a number' })
    .positive('Hourly rate must be greater than 0')
    .max(99999999.99, 'Hourly rate is too large'), // Decimal(10, 2)
  availability: optionalText('Availability', 200),
  experience: optionalText('Experience', 2000),
});

// Contracting company provider -> `contracting_companies` table
const contractingCompanyProviderSchema = z.object({
  ...providerFields,
  provider_type: z.literal('contracting_company'),
  name: requiredText('Company name', 150),
  rep_title: optionalText('Representative title'),
  found_at: z.coerce
    .date({ error: 'Foundation date must be a valid date' })
    .refine((date) => date <= new Date(), 'Foundation date cannot be in the future')
    .optional(),
});

export const providerSignupSchema = z.discriminatedUnion(
  'provider_type',
  [workerProviderSchema, contractingCompanyProviderSchema],
  { error: "provider_type must be either 'worker' or 'contracting_company'" }
);
```

**Key points:**
- **One provider endpoint, two shapes.** `z.discriminatedUnion` reads `provider_type` first, then validates the rest of the body against the matching schema. A worker must send `hourly_rate`; a contracting company must send `name`.
- **Trades come from the Prisma enum** (`trade_types`), so adding a trade to `schema.prisma` and running `npx prisma generate` is enough — the validator updates itself.
- **Server-controlled fields cannot be injected.** `z.object` drops keys it does not know, so sending `"status": "ACTIVE"` or `"doc_status": "APPROVED"` has no effect.
- **No `confirmPassword` field.** Checking that the two password boxes match is done in the frontend; the API only receives `password`.

---

## 7. MVC Implementation

### 7.1 — Repository (`src/repositories/auth.js`)

#### Sign up

```js
import prisma from '../config/DBconnection.js';

export const findUserByEmail = (email) => {
  return prisma.user.findUnique({
    where: { email },
    include: { admin: true, client: true, provider: true },
  });
};

export const findUserByEmailOrPhone = (email, phone_num) => {
  return prisma.user.findFirst({
    where: { OR: [{ email }, { phone_num }] },
    select: { email: true, phone_num: true },
  });
};

// Fields safe to return to the caller (never the password hash)
const publicUserSelect = {
  u_id: true,
  fname: true,
  lname: true,
  email: true,
  phone_num: true,
  city: true,
  area: true,
  street: true,
  status: true,
  preferred_lang: true,
};

// Nested writes run in a single transaction: users + clients rows
export const createClient = (userData) => {
  return prisma.user.create({
    data: {
      ...userData,
      client: { create: {} },
    },
    select: publicUserSelect,
  });
};

// Nested writes run in a single transaction:
// users + providers + provider_trades + (workers | contracting_companies)
export const createProvider = ({ userData, providerData, trades, subtype, subtypeData }) => {
  const subtypeRelation = subtype === 'worker' ? 'worker' : 'contractingCompany';

  return prisma.user.create({
    data: {
      ...userData,
      provider: {
        create: {
          ...providerData,
          trades: { create: trades.map((trade) => ({ trade })) },
          [subtypeRelation]: { create: subtypeData },
        },
      },
    },
    select: {
      ...publicUserSelect,
      provider: {
        select: {
          description: true,
          doc_status: true,
          trades: { select: { trade: true } },
          worker: {
            select: { hourly_rate: true, availability: true, experience: true },
          },
          contractingCompany: {
            select: { name: true, rep_title: true, found_at: true },
          },
        },
      },
    },
  });
};
```

> **Why nested writes?** A single `prisma.user.create` with nested `create` blocks is one database transaction. If any insert fails (e.g. a duplicate phone number), **none** of the rows are saved, so you never end up with a `users` row that has no `clients` / `providers` row.

#### Sessions

```js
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

#### Password reset

```js
// Only the newest link works: older unused tokens are deleted first
export const savePasswordResetToken = (user_id, token_hash, expires_at) => {
  return prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.deleteMany({
      where: { user_id, used_at: null },
    });

    return tx.passwordResetToken.create({
      data: { user_id, token_hash, expires_at },
    });
  });
};

export const findPasswordResetTokenByHash = (token_hash) => {
  return prisma.passwordResetToken.findUnique({
    where: { token_hash },
    include: { user: true },
  });
};

export const completePasswordReset = ({ resetTokenId, user_id, passwordHash }) => {
  return prisma.$transaction(async (tx) => {
    // Mark the token used only if nobody used it first (blocks double-submits)
    const marked = await tx.passwordResetToken.updateMany({
      where: { id: resetTokenId, used_at: null },
      data: { used_at: new Date() },
    });

    if (marked.count === 0) {
      return false;
    }

    await tx.user.update({
      where: { u_id: user_id },
      data: { password: passwordHash },
    });

    // Log out all existing sessions once password changes
    await tx.refreshToken.updateMany({
      where: { user_id, revoked_at: null },
      data: { revoked_at: new Date() },
    });

    return true;
  });
};
```

---

### 7.2 — Service (`src/services/auth.js`)

#### Shared session helper

```js
import crypto from 'node:crypto';
import * as authRepo from '../repositories/auth.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import {
  signAccessToken,
  generateRefreshToken,
  hashToken,
} from '../utils/token.js';
import { AppError } from '../utils/customError.js';
import { sendPasswordResetEmail } from '../utils/email.js';

const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

// The account role comes from whichever subtype row exists for the user.
const resolveUserRole = (user) => {
  if (user.role) return user.role;
  if (user.admin) return 'admin';
  if (user.provider) return 'provider';
  if (user.client) return 'client';
  return null;
};

const issueSession = async (user, ip = null, explicitRole = null) => {
  const role = explicitRole ?? resolveUserRole(user);
  if (!role) throw new AppError('User account has no assigned role', 403);

  const accessToken = signAccessToken({ sub: user.u_id, role });
  const { rawToken, tokenHash, expiresAt } = generateRefreshToken();

  await authRepo.createRefreshToken({
    user_id: user.u_id,
    token_hash: tokenHash,
    expires_at: expiresAt,
    ip_address: ip,
  });

  return { accessToken, rawToken, expiresAt, role };
};
```

The access token carries `{ sub, role }`, where `role` is the **account role** (`client`, `provider` or `admin`). The admin **sub-role** (`SUPER_ADMIN` / `MODERATOR`) is deliberately **not** put in the token; see [7.4](#74--auth-middleware-srcmiddlewaresauthmiddlewarejs).

#### Sign up

```js
const USER_FIELDS = [
  'fname', 'lname', 'email', 'phone_num',
  'city', 'area', 'street', 'preferred_lang',
];

const pick = (obj, keys) =>
  Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

// Friendly 409 before the insert. The DB unique constraints still guard
// against races (P2002 -> 409 in the global error handler).
const assertUserIsNew = async ({ email, phone_num }) => {
  const existing = await authRepo.findUserByEmailOrPhone(email, phone_num);
  if (!existing) return;

  if (existing.email === email) {
    throw new AppError('An account with this email already exists', 409);
  }
  throw new AppError('An account with this phone number already exists', 409);
};

const buildUserData = async (body) => ({
  ...pick(body, USER_FIELDS),
  password: await hashPassword(body.password),
});

export const signupClient = async (body, ip) => {
  await assertUserIsNew(body);

  const user = await authRepo.createClient(await buildUserData(body));
  const session = await issueSession(user, ip, 'client');

  return { user: { ...user, role: 'client' }, ...session };
};

export const signupProvider = async (body, ip) => {
  await assertUserIsNew(body);

  const subtypeFields =
    body.provider_type === 'worker'
      ? ['hourly_rate', 'availability', 'experience']
      : ['name', 'rep_title', 'found_at'];

  const user = await authRepo.createProvider({
    userData: await buildUserData(body),
    providerData: { description: body.description },
    trades: body.trades,
    subtype: body.provider_type,
    subtypeData: pick(body, subtypeFields),
  });
  const session = await issueSession(user, ip, 'provider');

  // Flatten the nested Prisma result into one `provider` object
  const { provider, ...userFields } = user;
  const { trades, worker, contractingCompany, ...providerFields } = provider;

  return {
    user: {
      ...userFields,
      role: 'provider',
      provider: {
        ...providerFields,
        provider_type: body.provider_type,
        trades: trades.map((t) => t.trade),
        ...(worker ?? contractingCompany),
      },
    },
    ...session,
  };
};
```

#### Login, refresh & logout

```js
export const login = async ({ email, password }, ip) => {
  const user = await authRepo.findUserByEmail(email);
  if (!user) throw new AppError('Invalid email or password', 401);

  const valid = await verifyPassword(user.password, password);
  if (!valid) throw new AppError('Invalid email or password', 401);

  if (user.status !== 'ACTIVE') {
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

#### Password reset

```js
export const requestPasswordReset = async (email) => {
  if (!email) return;

  // Unknown or inactive accounts return silently (no account enumeration)
  const user = await authRepo.findUserByEmail(email);
  if (!user || user.status !== 'ACTIVE') return;

  const rawToken = crypto.randomBytes(32).toString('hex');
  const hashedToken = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

  await authRepo.savePasswordResetToken(user.u_id, hashedToken, expiresAt);

  const clientUrl = (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/$/, '');
  const resetUrl = `${clientUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

  await sendPasswordResetEmail({
    to: user.email,
    name: user.fname,
    resetUrl,
  });
};

export const resetPassword = async ({ token, password }) => {
  const tokenHash = hashToken(token);
  const stored = await authRepo.findPasswordResetTokenByHash(tokenHash);

  if (!stored || stored.used_at || stored.expires_at < new Date()) {
    throw new AppError('Invalid or expired password reset token', 400);
  }

  const passwordHash = await hashPassword(password);
  const updated = await authRepo.completePasswordReset({
    resetTokenId: stored.id,
    user_id: stored.user_id,
    passwordHash,
  });

  // Another request used the same token between our check and the update
  if (!updated) {
    throw new AppError('Invalid or expired password reset token', 400);
  }
};
```

---

### 7.3 — Controller (`src/controllers/auth.js`)

```js
import * as authService from '../services/auth.js';
import {
  setAccessCookie,
  setRefreshCookie,
  clearAccessCookie,
  clearRefreshCookie,
} from '../utils/token.js';

// Signing up also logs the user in (same cookies as /login)
const sendSignupResponse = (res, { user, accessToken, rawToken, expiresAt }) => {
  setAccessCookie(res, accessToken);
  setRefreshCookie(res, rawToken, expiresAt);
  res.status(201).json({ status: 'success', data: { user } });
};

export const signupClient = async (req, res) => {
  const result = await authService.signupClient(req.body, req.ip);
  sendSignupResponse(res, result);
};

export const signupProvider = async (req, res) => {
  const result = await authService.signupProvider(req.body, req.ip);
  sendSignupResponse(res, result);
};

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

export const requestPasswordReset = async (req, res) => {
  await authService.requestPasswordReset(req.body.email);
  res.status(200).json({
    status: 'success',
    message: 'If an account with that email exists, a password reset link has been sent.',
  });
};

export const resetPassword = async (req, res) => {
  await authService.resetPassword(req.body);
  res.status(200).json({
    status: 'success',
    message: 'Password has been reset successfully.',
  });
};
```

---

### 7.4 — Auth Middleware (`src/middlewares/authMiddleware.js`)

Protect a route with `verifyAuth`, and restrict it to certain roles with `allowedTo`:

```js
import { AppError } from '../utils/customError.js';
import { verifyAccessToken } from '../utils/token.js';

export const verifyAuth = (req, res, next) => {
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

  req.user = {
    u_id: decoded.sub,
    role: decoded.role,
  };
  return next();
};

export const allowedTo = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required', 401));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError('You do not have permission to perform this action', 403));
    }

    return next();
  };
};
```

Usage:

```js
router.post('/', verifyAuth, allowedTo('client'), createPost); // in routes/posts.js, mounted at /api/v1/posts
```

`issueSession` signs `role` into the access token (see [7.2](#72--service-srcservicesauthjs)), and `refreshSession` re-derives it from the user's role relations, so `allowedTo` works on every protected route.

**Coarse vs fine checks.** `allowedTo` only answers "is this a client / provider / admin?". Ownership and state checks ("is this client the owner of this post?", "can this provider still withdraw?") belong in pure functions in `src/policies/`, called by services. See [the features plan, §2](../implementations/features_implementation_plan.md#2-core-design-rules-how-we-avoid-redundancy).

**Admin sub-roles.** Admin-only routes add `requireAdminRole(...)` after `verifyAuth`. It loads the admin row from the DB on each request (so a demoted or banned admin loses access immediately) and sets `req.user.adminRole`:

```js
router.get('/stats', verifyAuth, requireAdminRole(ADMIN_ROLES.SUPER_ADMIN), getStats); // super admin only
router.patch('/:userId/status', verifyAuth, requireAdminRole(), changeUserStatus);       // any admin
```

The full middleware is in [the features plan, §3.3](../implementations/features_implementation_plan.md#33-admin-sub-role-middleware).

> Tip: You can also normalise `JsonWebTokenError` and `TokenExpiredError` in `errorHandlingMiddleware.js` if you ever verify tokens elsewhere.

---

### 7.5 — Routes (`src/routes/auth.js`)

```js
import { Router } from 'express';
import { verifyAuth } from '../middlewares/authMiddleware.js';
import validate from '../middlewares/validatorMiddleware.js';
import {
  clientSignupSchema,
  providerSignupSchema,
  loginSchema,
  requestPasswordResetSchema,
  resetPasswordSchema,
  changePasswordSchema,
} from '../validations/authValidator.js';
import {
  signupClient,
  signupProvider,
  login,
  refresh,
  logout,
  requestPasswordReset,
  resetPassword,
  changePassword,
} from '../controllers/auth.js';

const router = Router();

router.post('/signup/client', validate({ body: clientSignupSchema }), signupClient);
router.post('/signup/provider', validate({ body: providerSignupSchema }), signupProvider);
router.post('/login', validate({ body: loginSchema }), login);
router.post('/refresh', refresh);
router.post('/logout', logout);
router.post(
  '/request-password-reset',
  validate({ body: requestPasswordResetSchema }),
  requestPasswordReset
);
router.post(
  '/reset-password',
  validate({ body: resetPasswordSchema }),
  resetPassword
);
router.post(
  '/change-password',
  verifyAuth,
  validate({ body: changePasswordSchema }),
  changePassword
);

export default router;
```

---

## 8. Request & Response Reference

### 8.1 — Sign Up a Client

`POST /api/v1/auth/signup/client`

| Field | Type | Required | Rules |
| :--- | :--- | :--- | :--- |
| `fname`, `lname` | string | ✅ | 1–50 chars |
| `email` | string | ✅ | Valid email, stored lowercase, must be unused |
| `phone_num` | string | ✅ | 8–15 digits, optional leading `+`, must be unused |
| `password` | string | ✅ | 8–128 chars |
| `city` | string | ✅ | 1–100 chars |
| `area` | string | | ≤ 100 chars |
| `street` | string | | ≤ 200 chars |
| `preferred_lang` | string | | ≤ 10 chars (e.g. `"ar"`, `"en"`) |

```json
{
  "fname": "Ahmed",
  "lname": "Ali",
  "email": "ahmed@example.com",
  "phone_num": "01012345678",
  "password": "secret123",
  "city": "Cairo",
  "area": "Nasr City"
}
```

**`201 Created`** (and `accessToken` + `refreshToken` cookies are set):

```json
{
  "status": "success",
  "data": {
    "user": {
      "u_id": "8f0c…",
      "fname": "Ahmed",
      "lname": "Ali",
      "email": "ahmed@example.com",
      "phone_num": "01012345678",
      "city": "Cairo",
      "area": "Nasr City",
      "street": null,
      "status": "ACTIVE",
      "preferred_lang": null,
      "role": "client"
    }
  }
}
```

### 8.2 — Sign Up a Provider

`POST /api/v1/auth/signup/provider`

All client fields above, **plus**:

| Field | Type | Required | Rules |
| :--- | :--- | :--- | :--- |
| `provider_type` | string | ✅ | `"worker"` or `"contracting_company"` |
| `description` | string | ✅ | 1–2000 chars |
| `trades` | string[] | ✅ | At least one, no duplicates, each a `trade_types` value (see below) |

**When `provider_type` is `"worker"`:**

| Field | Type | Required | Rules |
| :--- | :--- | :--- | :--- |
| `hourly_rate` | number | ✅ | > 0, at most `99999999.99` (numeric strings like `"150"` are accepted) |
| `availability` | string | | ≤ 200 chars |
| `experience` | string | | ≤ 2000 chars |

**When `provider_type` is `"contracting_company"`:**

| Field | Type | Required | Rules |
| :--- | :--- | :--- | :--- |
| `name` | string | ✅ | 1–150 chars (company name) |
| `rep_title` | string | | ≤ 100 chars (title of the person signing up, e.g. `"CEO"`) |
| `found_at` | date | | Any date string (e.g. `"2015-03-01"`), not in the future |

**Valid `trades` values:** `PLUMBING`, `ELECTRICAL`, `PAINTING`, `CARPENTRY`, `TILING`, `MARBLE_GRANITE`, `PLASTERING`, `GYPSUM_BOARD`, `ALUMETAL`, `HVAC`, `FLOORING`, `GLASS_MIRRORS`, `IRONWORK`, `INTERIOR_DESIGN`, `LANDSCAPING`, `SMART_HOME`.

Worker example:

```json
{
  "provider_type": "worker",
  "fname": "Mona",
  "lname": "Hassan",
  "email": "mona@example.com",
  "phone_num": "01198765432",
  "password": "secret123",
  "city": "Giza",
  "description": "Electrician with 10 years of experience in residential projects.",
  "trades": ["ELECTRICAL", "SMART_HOME"],
  "hourly_rate": 150,
  "availability": "Weekdays 9am–5pm"
}
```

Contracting company example:

```json
{
  "provider_type": "contracting_company",
  "fname": "Omar",
  "lname": "Saeed",
  "email": "omar@buildco.com",
  "phone_num": "01234567890",
  "password": "secret123",
  "city": "Alexandria",
  "description": "Full finishing and renovation company.",
  "trades": ["PAINTING", "TILING", "PLUMBING"],
  "name": "BuildCo Contracting",
  "rep_title": "Managing Director",
  "found_at": "2015-03-01"
}
```

**`201 Created`** (and cookies are set). Worker response:

```json
{
  "status": "success",
  "data": {
    "user": {
      "u_id": "3b1d…",
      "fname": "Mona",
      "lname": "Hassan",
      "email": "mona@example.com",
      "phone_num": "01198765432",
      "city": "Giza",
      "area": null,
      "street": null,
      "status": "ACTIVE",
      "preferred_lang": null,
      "role": "provider",
      "provider": {
        "description": "Electrician with 10 years of experience in residential projects.",
        "doc_status": "PENDING",
        "provider_type": "worker",
        "trades": ["ELECTRICAL", "SMART_HOME"],
        "hourly_rate": "150",
        "availability": "Weekdays 9am–5pm",
        "experience": null
      }
    }
  }
}
```

A contracting company gets `name`, `rep_title` and `found_at` inside `provider` instead of the worker fields.

> **Note:** `hourly_rate` comes back as a **string** (`"150"`) because Prisma returns `Decimal` columns as `Decimal` objects, which serialise to strings in JSON. `found_at` comes back as an ISO date string.

> **Provider verification:** every new provider starts with `doc_status: "PENDING"`. Verification documents are uploaded after sign up with `POST /providers/me/docs`, and an admin approves or rejects them. Until `doc_status` is `APPROVED`, the provider is hidden from search and cannot apply to posts, but can still log in, edit their profile and upload docs (see [the features plan, §7.2 and §15](../implementations/features_implementation_plan.md#15-business-rules)).

### 8.3 — Login

`POST /api/v1/auth/login`

```json
{ "email": "ahmed@example.com", "password": "secret123" }
```

**`200 OK`** → `{ "status": "success" }` and cookies are set.

### 8.4 — Refresh & Logout

- `POST /api/v1/auth/refresh` — no body. Reads the `refreshToken` cookie, sets a new cookie pair. **`200 OK`** → `{ "status": "success" }`.
- `POST /api/v1/auth/logout` — no body. Revokes the refresh token and clears both cookies. **`204 No Content`**.

### 8.5 — Password Reset Flow

```
1. User clicks "Forgot password"  ──►  POST /request-password-reset { email }
                                         │
                                         ▼
2. Server emails a link:  {CLIENT_URL}/reset-password?token=<raw token>
                                         │
                                         ▼
3. Frontend reset page reads `token` from the URL, asks for the new password
                                         │
                                         ▼
4. Frontend sends  ──►  POST /reset-password { token, password }
                                         │
                                         ▼
5. Password updated, token marked used, ALL sessions logged out ──► user logs in again
```

**Step 1 — request the link:** `POST /api/v1/auth/request-password-reset`

```json
{ "email": "ahmed@example.com" }
```

**`200 OK`** — always the same response, whether or not the account exists:

```json
{
  "status": "success",
  "message": "If an account with that email exists, a password reset link has been sent."
}
```

**Step 4 — set the new password:** `POST /api/v1/auth/reset-password`

```json
{ "token": "<token from the URL>", "password": "newSecret123" }
```

**`200 OK`**:

```json
{ "status": "success", "message": "Password has been reset successfully." }
```

**Rules:**
- The link is valid for **15 minutes** and works **once**.
- Requesting a new link **invalidates any older unused link** for that user.
- Inactive accounts (`BANNED` / `SUSPENDED`) do not receive a link.
- A successful reset **revokes every refresh token** for the user, so all devices are logged out. The frontend should send the user to the login page afterwards.
- The frontend should show a **"Confirm password"** box and check it matches before calling this endpoint — the API only takes `password`.

### 8.6 — Change Password

`POST /api/v1/auth/change-password` requires the current `accessToken` cookie and verifies the current password before changing it:

```json
{
  "oldPassword": "currentSecret123",
  "newPassword": "newSecret123",
  "confirmPassword": "newSecret123"
}
```

The confirmation must match the new password. On success, the server revokes all active refresh tokens and clears both session cookies; the user must log in again.

**`200 OK`**:

```json
{
  "status": "success",
  "message": "Password changed successfully. Please log in again."
}
```

### 8.7 — Error Responses

| Status | When | Example `message` |
| :--- | :--- | :--- |
| `400` | Body fails validation | `"Validation failed"` + `errors` array |
| `400` | Reset token wrong, expired, or already used | `"Invalid or expired password reset token"` |
| `401` | Wrong email or password | `"Invalid email or password"` |
| `401` | Current password is incorrect during password change | `"Current password is incorrect"` |
| `401` | Refresh cookie missing / invalid / expired / reused | `"Refresh token missing"`, `"Invalid refresh token"`, … |
| `403` | Login to a `BANNED` or `SUSPENDED` account | `"Account is not active"` |
| `409` | Sign up with an email or phone number already in use | `"An account with this email already exists"` |
| `404` | Authenticated account no longer exists | `"User account not found"` |
| `500` | Reset email could not be sent | `"Failed to send password reset email. Please try again later."` |

Validation error example:

```json
{
  "status": "fail",
  "message": "Validation failed",
  "errors": [
    { "field": "hourly_rate", "message": "Hourly rate must be greater than 0" },
    { "field": "trades", "message": "Select at least one trade" }
  ]
}
```

---

## 9. Security Checklist

**Sessions**
- [ ] `cookieParser()` registered before routes in `src/app.js`
- [ ] Passwords hashed with `argon2id` (`hashPassword`) — never stored, returned or logged in plaintext
- [ ] Access tokens short-lived (`15m`) and stored in an `HttpOnly` cookie
- [ ] Refresh tokens random (`crypto.randomBytes(64)`), stored **only as SHA-256 hashes** in `refresh_tokens`
- [ ] Both cookies use `httpOnly: true`, `sameSite: 'strict'`, `secure: true` in production, and `path: '/api/v1'`
- [ ] Refresh token rotation + reuse detection enabled in `authService.refreshSession`
- [ ] `JWT_ACCESS_SECRET` kept in `.env` (never committed)
- [ ] Access token carries the account `role` (`client` / `provider` / `admin`) so `allowedTo` works; the admin sub-role is **not** in the token and is loaded from the DB by `requireAdminRole` (see 7.4)

**Sign up**
- [ ] Every sign up body passes through its Zod schema; unknown fields (`status`, `doc_status`, …) are stripped
- [ ] Sign up responses use `publicUserSelect` — the password hash is never returned
- [ ] Account rows are created with a single nested write, so a failed sign up leaves no partial rows
- [ ] Duplicate email / phone returns `409`, with DB unique constraints as the final guard

**Password reset**
- [ ] Reset tokens random (`crypto.randomBytes(32)`), stored **only as SHA-256 hashes**
- [ ] Links expire after 15 minutes and are single-use (`used_at`)
- [ ] `request-password-reset` gives the same response for known and unknown emails
- [ ] A successful reset revokes all of the user's refresh tokens
- [ ] SMTP credentials and `CLIENT_URL` kept in `.env`

**Password change**
- [ ] `change-password` requires a valid access token and verifies the current password
- [ ] New password and confirmation are validated before the password hash is updated
- [ ] A successful change revokes all refresh tokens and clears both session cookies
