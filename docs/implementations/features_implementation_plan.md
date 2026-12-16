# 🧭 Features Implementation Plan

This guide explains how to build every Shatably feature (client, provider, moderator and super admin) on top of the existing **Route → Validator → Controller → Service → Repository** architecture. The goal is **no duplicated logic**: when a client and a provider open the same screen, they call the **same endpoint**, and the backend decides what each one may see and do.

> Read [backend_architecture_documentation.md](../coding-standards/backend_architecture_documentation.md), [auth_guide.md](../technologies/auth_guide.md) and the mandatory [ImplementationRules.md](ImplementationRules.md) first. This plan assumes the auth slice (`src/*/auth.js`) is the template every new module copies.

---

## 📑 Table of Contents

1. [Feature Scope](#1-feature-scope)
2. [Core Design Rules](#2-core-design-rules-how-we-avoid-redundancy)
3. [Roles & Permission Model](#3-roles--permission-model)
4. [Required Schema Changes](#4-required-schema-changes-one-migration)
5. [New Folders & Shared Building Blocks](#5-new-folders--shared-building-blocks)
6. [Module Template (worked example: posts)](#6-module-template-worked-example-posts)
7. [Modules & Endpoints](#7-modules--endpoints)
8. [Shared Screens: one endpoint, different permissions](#8-shared-screens-one-endpoint-different-permissions)
9. [Status Lifecycles](#9-status-lifecycles)
10. [Notifications](#10-notifications)
11. [File Uploads](#11-file-uploads)
12. [Screen → Endpoint Map](#12-screen--endpoint-map)
13. [Implementation Order](#13-implementation-order)
14. [Testing Strategy](#14-testing-strategy)
15. [Business Rules](#15-business-rules)

---

## 1. Feature Scope

| Actor | Features |
|---|---|
| **Client** | Add post · Invite providers (view/search providers) · Accept/decline applications · Confirm milestones · Upload payment verification · Profile management · Chat · Contract details · Notifications · Review |
| **Provider** | Apply to a post and view its details · Profile management (incl. portfolio) · Milestone status (done / not yet) · View payment status · Contract details (incl. reviews) · Chat · Notifications · Search jobs / recommended jobs |
| **Super Admin** | Add admins and assign roles · Modify any status · Verify docs · View users / posts / payments / reviews / docs · Reports & stats |
| **Moderator** | Everything the super admin does **except** stats/reports and adding admins |

---

## 2. Core Design Rules (how we avoid redundancy)

These seven rules are the whole idea. Every module below follows them.

### Rule 1: One resource, one router. No per-role routers.
There is **no** `/client/posts` plus `/provider/posts` plus `/admin/posts`. There is only `/posts`. The admin dashboard tabs (posts, payments, reviews, docs, users) call the **same** list endpoints as everyone else. Only things that exist for admins alone (managing admins, stats) live under `/admin`.

### Rule 2: Controllers pass a `viewer` to services
`verifyAuth` already sets `req.user = { u_id, role }`. Every controller forwards it as `viewer`:

```js
export const getPost = async (req, res) => {
  const result = await postService.getPost(req.user, req.params.postId);
  res.json({ status: 'success', data: result });
};
```

The service uses the viewer to decide what to load, what to hide, and what the viewer is allowed to do.

### Rule 3: Permission logic lives in `src/policies/` (pure functions)
Routes do **coarse** checks (`allowedTo('client')`: "only clients can create posts").
Policies do **fine** checks ("is this client the *owner* of this post?", "can this provider still withdraw?").
Policies are pure functions with no DB access and no `req`/`res`, so they are reused by every service and are easy to unit-test.

### Rule 4: Services return `permissions` with the data
For shared screens, the service response includes a `permissions` object computed by the policy. The frontend renders buttons from it (`Apply`, `+ Invite`, `Accept`, `Decline`, `✓ Done`…) and **never** re-implements role logic.

```json
{ "post": { "...": "..." }, "permissions": { "canApply": true, "canInvite": false, "canEdit": false } }
```

The backend still enforces every action; `permissions` is only a UI hint.

### Rule 5: One status-change function per entity
Every status change (by a client, a provider, or an admin's "modify any status") goes through **one** service function per entity, e.g. `applicationService.changeStatus(viewer, appId, nextStatus)`. Who may make which transition is defined **once** in a transitions table ([§9](#9-status-lifecycles)). That way side effects (create contract, notify, recompute rating…) run no matter who triggered the change.

All status endpoints share one shape: `PATCH /<resource>/:id/status` with body `{ "status": "...", "reason": "optional" }`.

### Rule 6: List endpoints are scoped by the viewer
`GET /posts`, `GET /contracts`, `GET /payments` and similar are **one endpoint each**. The policy turns the viewer into a scope:

| Viewer | `GET /contracts` returns |
|---|---|
| client | contracts on their own posts |
| provider | contracts on their own applications |
| admin | all contracts (filterable) |

### Rule 7: 404 when you can't see it, 403 when you can see it but can't act
- A provider asking for another provider's application gets **404** (we don't confirm it exists).
- A client viewing their own post but trying to apply to it gets **403**.
- An action that is not allowed from the current status gets **409** (e.g. accepting an already rejected application).

---

## 3. Roles & Permission Model

### 3.1 Roles

| Layer | Values | Where it comes from |
|---|---|---|
| Account role (JWT `role`) | `client`, `provider`, `admin` | Already signed into the access token by `issueSession` ([src/services/auth.js](../../src/services/auth.js)) |
| Admin role | `SUPER_ADMIN`, `MODERATOR` | `admins.role` (becomes an enum, see [§4](#4-required-schema-changes-one-migration)) |
| Account status | `ACTIVE`, `SUSPENDED`, `BANNED` | `users.status` |
| Provider verification | `PENDING`, `APPROVED`, `REJECTED` | `providers.doc_status` |

### 3.2 Constants (one place)

```js
// src/utils/constants.js
export const ROLES = Object.freeze({ CLIENT: 'client', PROVIDER: 'provider', ADMIN: 'admin' });
export const ADMIN_ROLES = Object.freeze({ SUPER_ADMIN: 'SUPER_ADMIN', MODERATOR: 'MODERATOR' });
export const PLATFORM_FEE_PERCENT = Number(process.env.PLATFORM_FEE_PERCENT) || 10;
```

Replace the string literals `'client'` / `'provider'` / `'admin'` in `services/auth.js` with these constants while you're there.

### 3.3 Admin sub-role middleware

The admin role is **not** put in the JWT. It's loaded from the DB on admin-only routes, so a demoted or banned admin loses access immediately, not after 15 minutes. Admin traffic is small, so the extra query costs nothing.

```js
// src/middlewares/authMiddleware.js  (add next to verifyAuth / allowedTo)
import * as adminService from '../services/admins.js';

export const requireAdminRole = (...adminRoles) => async (req, res, next) => {
  if (req.user?.role !== ROLES.ADMIN) {
    return next(new AppError('You do not have permission to perform this action', 403));
  }

  const admin = await adminService.getActiveAdmin(req.user.u_id); // null if missing or not ACTIVE
  if (!admin) return next(new AppError('You do not have permission to perform this action', 403));

  req.user.adminRole = admin.role;
  if (adminRoles.length && !adminRoles.includes(admin.role)) {
    return next(new AppError('You do not have permission to perform this action', 403));
  }
  return next();
};
```

Usage:

```js
router.get('/stats', verifyAuth, requireAdminRole(ADMIN_ROLES.SUPER_ADMIN), getStats); // super admin only
router.patch('/:userId/status', verifyAuth, requireAdminRole(), changeUserStatus);       // any admin
```

> Account status: login and refresh already block non-`ACTIVE` users. When an admin bans or suspends a user, the users service must also call `authRepo.revokeAllUserTokens(u_id)` so the user is logged out at the next refresh (at most `JWT_ACCESS_EXPIRES_IN` later).

### 3.4 Permission matrix (summary)

✅ allowed · 👤 only on own/related records · ❌ not allowed

| Capability | Client | Provider | Moderator | Super Admin |
|---|:-:|:-:|:-:|:-:|
| View / edit own profile & password | ✅ | ✅ | ✅ | ✅ |
| Create / edit / cancel post | 👤 | ❌ | ❌ | ❌ |
| Browse open posts, recommended jobs | ❌ | ✅ | ✅ (all statuses) | ✅ (all statuses) |
| View post details | 👤 own | ✅ open, or one they applied to / were invited to | ✅ | ✅ |
| Search providers / view provider profile | ✅ | ✅ | ✅ | ✅ |
| Invite provider to post | 👤 own post | ❌ | ❌ | ❌ |
| Apply to post (also accepts an invitation) | ❌ | ✅ verified only | ❌ | ❌ |
| Accept / decline application | 👤 own post | ❌ | override | override |
| Withdraw application / decline invitation | ❌ | 👤 | ❌ | ❌ |
| View contract details | 👤 | 👤 | ✅ | ✅ |
| Mark milestone in progress / done | ❌ | 👤 | override | override |
| Approve / reject a done milestone | 👤 | ❌ | override | override |
| Upload payment verification | 👤 | ❌ | ❌ | ❌ |
| Approve / reject payment | ❌ | ❌ | ✅ | ✅ |
| Write review | 👤 completed contract | ❌ | ❌ | ❌ |
| Publish / unpublish review | ❌ | ❌ | ✅ | ✅ |
| Upload verification docs | ❌ | 👤 | ❌ | ❌ |
| Verify docs (approve / reject) | ❌ | ❌ | ✅ | ✅ |
| Chat | 👤 | 👤 | ❌ | ❌ |
| Notifications | 👤 | 👤 | 👤 | 👤 |
| Change any user's status | ❌ | ❌ | ✅ (not admins) | ✅ |
| Add admins / assign admin roles | ❌ | ❌ | ❌ | ✅ |
| Stats & reports | ❌ | ❌ | ❌ | ✅ |

---

## 4. Required Schema Changes (one migration)

The current schema is almost enough. The migration adds what is missing ([§4.1](#41-additions--changes)) and drops tables we won't use ([§4.2](#42-removed-tables)).

### 4.1 Additions & changes

These gaps block specific features:

| # | Change | Why (which feature breaks without it) |
|---|---|---|
| 1 | **`Notification.recipient_id`** (FK → `users.u_id`, `onDelete: Cascade`, indexed) | Notifications currently have **no owner**, so "my notifications" can't be queried. |
| 2 | **`Notification.type`** (enum) and **`Notification.link`** (string) | The frontend needs to know what was notified and where to navigate. The 1:1 `noti_id` columns can only point to one notification per row, but an application produces several (new → client, accepted → provider). |
| 3 | **`MilestoneStatus` + `COMPLETED`** | The current enum has no "done/approved" state (`PENDING, IN_PROGRESS, SUBMITTED, REJECTED`). Provider "done" = `SUBMITTED`, client confirms = `COMPLETED`. |
| 4 | **`enum AdminRole { SUPER_ADMIN MODERATOR }`**, with `Admin.role AdminRole` | Prevents typos such as `"super-admin"` from silently giving no permissions. |
| 5 | **`JobPostTrade.type` → `trade_types`** | Needed to match posts to provider trades for search and **recommended jobs**. A free string can't be matched reliably. |
| 6 | **`created_at` on `users` and `contracts`** (`@default(now())`) | Stats and reports ("new users this month", "contracts per month") need timestamps. |
| 7 | *(Optional)* Indexes: `job_posts(status, created_at)`, `job_applications(provider_id)`, `notifications(recipient_id, status)`, `messages(chat_id, sent_at)` | List and search performance. |

```prisma
enum AdminRole {
  SUPER_ADMIN
  MODERATOR
}

enum NotificationType {
  NEW_APPLICATION
  APPLICATION_STATUS
  NEW_INVITATION
  INVITATION_STATUS
  MILESTONE_STATUS
  PAYMENT_STATUS
  DOC_STATUS
  NEW_REVIEW
  NEW_MESSAGE
  ACCOUNT_STATUS
  POST_STATUS
}

enum MilestoneStatus {
  PENDING
  IN_PROGRESS
  SUBMITTED
  COMPLETED
  REJECTED
}

model Notification {
  notification_id String             @id @default(uuid()) @db.Uuid
  recipient_id    String             @db.Uuid
  type            NotificationType
  message         String             @db.Text
  link            String?
  status          NotificationStatus @default(UNREAD)
  created_at      DateTime           @default(now())

  recipient User @relation("UserNotifications", fields: [recipient_id], references: [u_id], onDelete: Cascade)
  // ...existing back-relations unchanged

  @@index([recipient_id, status])
  @@map("notifications")
}
// + in model User:   notifications Notification[] @relation("UserNotifications")
//                    created_at    DateTime @default(now())
// + in model Admin:  role AdminRole @default(MODERATOR)
// + in model JobPostTrade: type trade_types
// + in model Contract: created_at DateTime @default(now())
```

Keep the existing `noti_id` columns: they store the **latest** notification about that row, which keeps the ERD intact. `link` makes every notification navigable, including older ones.

### 4.2 Removed tables

These tables have no feature that uses them, so the same migration drops them (together with their back-relation fields):

| Table (model) | Why it goes | Also remove |
|---|---|---|
| `teams` (`Team`) | Teams are not a provider type we support. Providers are only **workers** or **contracting companies**. | `Provider.team`, `Worker.ledTeams` |
| `team_members` (`TeamMember`) | Only exists for `Team`. | `Worker.teamMembership` |
| `invitation_applications` (`InvitationApplication`) | Redundant. Both `job_invitations` and `job_applications` are `@@unique([post_id, provider_id])`, so an invitation's application is simply the application with the same `(post_id, provider_id)`. The link table stores nothing a join can't derive. | `JobInvitation.invitationApplication`, `JobApplication.invitationApplication` |

```prisma
// - model Team { ... }                      (delete)
// - model TeamMember { ... }                (delete)
// - model InvitationApplication { ... }     (delete)
// - in model Provider:       team                  Team?
// - in model Worker:         ledTeams              Team?  @relation("WorkerLeadsTeam")
//                            teamMembership        TeamMember?
// - in model JobInvitation:  invitationApplication InvitationApplication?
// - in model JobApplication: invitationApplication InvitationApplication?
```

Nothing in `src/` uses these models today (auth sign-up already creates only workers and contracting companies), so dropping them breaks no existing code.

**Seed the first super admin.** Admins never sign up. Add `prisma/seed.js` (the `prisma:seed` script already exists) that creates one `User` + `Admin { role: SUPER_ADMIN }` from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` env variables, hashing the password with `utils/password.js`.

---

## 5. New Folders & Shared Building Blocks

### 5.1 Layout

Every module follows the existing naming (`routes/auth.js`, `validations/authValidator.js`, `docs/yaml/auth.yaml`, …):

```text
src/
├── policies/                 # NEW: pure permission + transition rules (no DB, no req/res)
│   ├── transitions.js        #   every status machine, defined once
│   ├── posts.js
│   ├── applications.js
│   ├── contracts.js
│   └── ...
├── routes/        users.js providers.js posts.js applications.js invitations.js
│                  contracts.js payments.js reviews.js chats.js notifications.js admin.js
├── controllers/   (same names)
├── services/      (same names) + admins.js + stats.js
├── repositories/  (same names) + admins.js + stats.js + transaction.js
├── validations/   common.js + <module>Validator.js
├── middlewares/   authMiddleware.js (+requireAdminRole, +resolveMe), uploadMiddleware.js (NEW)
└── utils/         constants.js, pagination.js, storage.js (NEW)
docs/yaml/         one <module>.yaml per router
tests/unit/        <module>Service.test.js, <module>Policy.test.js, <module>Routes.test.js
```

### 5.2 Shared validators: `src/validations/common.js`

Move the reusable field rules **out of** `authValidator.js` into here, and import them in both auth and users validators (the profile update reuses the signup fields).

```js
import { z } from 'zod';

export const emailField = z.string().trim().toLowerCase().email('Please provide a valid email address');
export const passwordField = z.string().min(8, '...').max(128, '...');
export const requiredText = (label, max = 100) => z.string().trim().min(1, `${label} is required`).max(max, `...`);
export const optionalText = (label, max = 100) => z.string().trim().max(max, `...`).optional();

export const uuidParams = (...names) =>
  z.object(Object.fromEntries(names.map((n) => [n, z.uuid(`${n} must be a valid id`)])));

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const statusBody = (enumObject) =>
  z.object({
    status: z.enum(Object.values(enumObject)),
    reason: z.string().trim().max(500).optional(),
  });
```

`statusBody` takes the Prisma enums (`import { ApplicationStatus } from '@prisma/client'`), so the validator always matches the DB.

### 5.3 Pagination: `src/utils/pagination.js`

```js
export const toPage = ({ page, limit }) => ({ skip: (page - 1) * limit, take: limit });
export const pageMeta = ({ page, limit }, total) => ({ page, limit, total, pages: Math.ceil(total / limit) });
```

List responses always look like `{ status: 'success', data: { items: [...], meta: { page, limit, total, pages } } }`.

### 5.4 Transactions across repositories: `src/repositories/transaction.js`

Some actions touch several tables (accepting an application updates the application, creates a contract, updates the post and creates a notification). Services must stay DB-agnostic, so they never import `prisma`. Instead:

```js
// src/repositories/transaction.js
import prisma from '../config/DBconnection.js';
export const runInTransaction = (work) => prisma.$transaction(work);
```

Every repository function takes an optional `db` argument that defaults to `prisma`:

```js
// src/repositories/applications.js
export const updateStatus = (app_id, status, db = prisma) =>
  db.jobApplication.update({ where: { app_id }, data: { status } });
```

The service composes them:

```js
await runInTransaction(async (tx) => {
  await applicationRepo.updateStatus(app.app_id, 'ACCEPTED', tx);
  await contractRepo.create({ app_id: app.app_id }, tx);
  await postRepo.updateStatus(app.post_id, 'IN_PROGRESS', tx);
  await notificationService.notify({ ... }, tx);
});
```

### 5.5 The `me` alias: `resolveMe`

So we don't need both `/providers/me/docs` and `/providers/:providerId/docs`, a tiny middleware turns `me` into the caller's id. Put it **before** `validate`:

```js
export const resolveMe = (param) => (req, res, next) => {
  if (req.params[param] === 'me') req.params[param] = req.user.u_id;
  next();
};

router.get('/:providerId/docs', verifyAuth, resolveMe('providerId'), validate({ params: uuidParams('providerId') }), listDocs);
```

### 5.6 Policies: `src/policies/<module>.js`

Each policy file exports three kinds of functions:

| Function | Purpose | Example |
|---|---|---|
| `relationTo(viewer, record)` | How is the viewer related to this record? | `'owner'`, `'applicant'`, `'participant'`, `'admin'`, `'public'`, `'none'` |
| `canView(viewer, record, ctx)` | May the viewer see it at all? (else 404) | |
| `permissionsFor(viewer, record, ctx)` | Which actions are allowed now? Returned to the frontend. | `{ canApply, canInvite, ... }` |
| `scopeFor(viewer)` | Filter for list endpoints (plain object, not Prisma syntax) | `{ postedBy: viewer.u_id }` |

`ctx` carries data the service already loaded (e.g. `myApplication`), so policies never query.

### 5.7 Transitions: `src/policies/transitions.js`

```js
// actor values come from relationTo(); 'admin' covers moderators and super admins
export const TRANSITIONS = {
  jobPost: {
    OPEN:        { CANCELLED: ['owner'], IN_PROGRESS: ['system'], BANNED: ['admin'] },
    IN_PROGRESS: { COMPLETED: ['owner', 'system'], CANCELLED: ['admin'], BANNED: ['admin'] },
    BANNED:      { OPEN: ['admin'] },
  },
  application: {
    PENDING: { ACCEPTED: ['owner', 'admin'], REJECTED: ['owner', 'admin'], WITHDRAWN: ['applicant'] },
  },
  invitation: {
    PENDING: { ACCEPTED: ['system'], DECLINED: ['invitee'] }, // ACCEPTED only happens by applying
  },
  contract: {
    ACTIVE: { COMPLETED: ['system', 'admin'], TERMINATED: ['admin'] },
  },
  milestone: {
    PENDING:     { IN_PROGRESS: ['provider', 'admin'], SUBMITTED: ['provider', 'admin'] },
    IN_PROGRESS: { SUBMITTED: ['provider', 'admin'] },
    SUBMITTED:   { COMPLETED: ['client', 'admin'], REJECTED: ['client', 'admin'] },
    REJECTED:    { IN_PROGRESS: ['provider', 'admin'], SUBMITTED: ['provider', 'admin'] },
  },
  payment: {
    UNPAID:               { PENDING_VERIFICATION: ['system'] },  // via upload
    PENDING_VERIFICATION: { COMPLETED: ['admin'], REJECTED: ['admin'] },
    REJECTED:             { PENDING_VERIFICATION: ['system'] },  // re-upload
    COMPLETED:            { REJECTED: ['admin'] },               // admin correction
  },
  review: {
    PUBLISHED:   { UNPUBLISHED: ['admin'] },
    UNPUBLISHED: { PUBLISHED: ['admin'] },
  },
  providerDocs: {
    PENDING:  { APPROVED: ['admin'], REJECTED: ['admin'] },
    APPROVED: { REJECTED: ['admin'] },
    REJECTED: { APPROVED: ['admin'], PENDING: ['system'] },      // new upload resets to PENDING
  },
  user: {
    ACTIVE:    { SUSPENDED: ['admin'], BANNED: ['admin'] },
    SUSPENDED: { ACTIVE: ['admin'], BANNED: ['admin'] },
    BANNED:    { ACTIVE: ['admin'] },
  },
};

export const allowedNextStatuses = (entity, from, actor) =>
  Object.entries(TRANSITIONS[entity][from] ?? {})
    .filter(([, actors]) => actors.includes(actor))
    .map(([to]) => to);

export const assertTransition = (entity, from, to, actor) => {
  if (from === to) throw new AppError(`Already ${to}`, 409);
  const actors = TRANSITIONS[entity][from]?.[to];
  if (!actors) throw new AppError(`Cannot change ${entity} from ${from} to ${to}`, 409);
  if (!actors.includes(actor)) throw new AppError('You do not have permission to perform this action', 403);
};
```

`'system'` means the transition only happens as a side effect inside another service function, never from a `PATCH .../status` request. This table **is** the "modify any status" feature for admins. Widening or narrowing admin power is a one-line change.

---

## 6. Module Template (worked example: posts)

Copy this shape for every module.

### 6.1 Route

```js
// src/routes/posts.js
import { Router } from 'express';
import { JobPostStatus } from '@prisma/client';
import validate from '../middlewares/validatorMiddleware.js';
import { verifyAuth, allowedTo } from '../middlewares/authMiddleware.js';
import { uploadImages } from '../middlewares/uploadMiddleware.js';
import { uuidParams, statusBody } from '../validations/common.js';
import { createPostSchema, updatePostSchema, listPostsQuery } from '../validations/postValidator.js';
import { createApplicationSchema } from '../validations/applicationValidator.js';
import { createInvitationSchema } from '../validations/invitationValidator.js';
import * as posts from '../controllers/posts.js';
import * as applications from '../controllers/applications.js';
import * as invitations from '../controllers/invitations.js';
import { ROLES } from '../utils/constants.js';

const router = Router();
router.use(verifyAuth); // every post route needs a logged-in user

const postId = validate({ params: uuidParams('postId') });

router.get('/', validate({ query: listPostsQuery }), posts.listPosts);                 // scoped per role
router.get('/recommended', allowedTo(ROLES.PROVIDER), posts.listRecommended);
router.post('/', allowedTo(ROLES.CLIENT), uploadImages('photos', 10), validate({ body: createPostSchema }), posts.createPost);
router.get('/:postId', postId, posts.getPost);                                          // shared screen
router.patch('/:postId', allowedTo(ROLES.CLIENT), postId, validate({ body: updatePostSchema }), posts.updatePost);
router.patch('/:postId/status', allowedTo(ROLES.CLIENT, ROLES.ADMIN), postId, validate({ body: statusBody(JobPostStatus) }), posts.changeStatus);

// nested creation endpoints (handled by their own modules' controllers)
router.post('/:postId/applications', allowedTo(ROLES.PROVIDER), postId, validate({ body: createApplicationSchema }), applications.apply);
router.post('/:postId/invitations', allowedTo(ROLES.CLIENT), postId, validate({ body: createInvitationSchema }), invitations.invite);

export default router;
```

Mount in [src/app.js](../../src/app.js): `app.use('/api/v1/posts', postRouter);`

> Note that `/recommended` is declared **before** `/:postId`, otherwise Express matches `recommended` as an id.

### 6.2 Controller (thin: HTTP only)

```js
// src/controllers/posts.js
import * as postService from '../services/posts.js';

export const getPost = async (req, res) => {
  const data = await postService.getPost(req.user, req.params.postId);
  res.json({ status: 'success', data });
};

export const changeStatus = async (req, res) => {
  const post = await postService.changeStatus(req.user, req.params.postId, req.body);
  res.json({ status: 'success', data: { post } });
};
```

### 6.3 Policy (pure)

```js
// src/policies/posts.js
import { ROLES } from '../utils/constants.js';
import { allowedNextStatuses } from './transitions.js';

export const relationToPost = (viewer, post) => {
  if (viewer.role === ROLES.ADMIN) return 'admin';
  if (viewer.role === ROLES.CLIENT && post.posted_by === viewer.u_id) return 'owner';
  if (viewer.role === ROLES.PROVIDER) return 'provider';
  return 'none';
};

export const canViewPost = (viewer, post, { myApplication, myInvitation } = {}) => {
  const rel = relationToPost(viewer, post);
  if (rel === 'admin' || rel === 'owner') return true;
  if (rel === 'provider') return post.status === 'OPEN' || Boolean(myApplication || myInvitation);
  return false;
};

export const postPermissions = (viewer, post, { myApplication, providerVerified } = {}) => {
  const rel = relationToPost(viewer, post);
  const isOpen = post.status === 'OPEN';
  return {
    canEdit: rel === 'owner' && isOpen,
    canInvite: rel === 'owner' && isOpen,
    canViewApplications: rel === 'owner' || rel === 'admin',
    canApply: rel === 'provider' && isOpen && !myApplication && Boolean(providerVerified),
    canWithdraw: rel === 'provider' && myApplication?.status === 'PENDING',
    allowedStatuses: allowedNextStatuses('jobPost', post.status, rel),
  };
};

export const postScopeFor = (viewer) => {
  if (viewer.role === ROLES.CLIENT) return { postedBy: viewer.u_id };             // "My posts"
  if (viewer.role === ROLES.PROVIDER) return { statuses: ['OPEN'] };              // job search
  return {};                                                                      // admin: everything
};
```

### 6.4 Service (business rules + composing the response per viewer)

```js
// src/services/posts.js
import * as postRepo from '../repositories/posts.js';
import * as applicationRepo from '../repositories/applications.js';
import * as invitationRepo from '../repositories/invitations.js';
import * as providerRepo from '../repositories/providers.js';
import { NotFoundError } from '../utils/customError.js';
import { canViewPost, postPermissions, relationToPost } from '../policies/posts.js';

export const getPost = async (viewer, postId) => {
  const post = await postRepo.findById(postId); // includes trades + photos
  if (!post) throw new NotFoundError('Post');

  const rel = relationToPost(viewer, post);
  const ctx = {};

  if (rel === 'provider') {
    [ctx.myApplication, ctx.myInvitation, ctx.providerVerified] = await Promise.all([
      applicationRepo.findByPostAndProvider(postId, viewer.u_id),
      invitationRepo.findByPostAndProvider(postId, viewer.u_id),
      providerRepo.isVerified(viewer.u_id),
    ]);
  }

  if (!canViewPost(viewer, post, ctx)) throw new NotFoundError('Post');

  const data = { post, permissions: postPermissions(viewer, post, ctx) };

  if (rel === 'owner' || rel === 'admin') {
    data.applications = await applicationRepo.listForPost(postId); // with provider summary + milestones
    data.invitations = await invitationRepo.listForPost(postId);
  } else {
    data.myApplication = ctx.myApplication ?? null;
    data.myInvitation = ctx.myInvitation ?? null;
  }
  return data;
};
```

The screen in the sketch (title, description, photos, Applications accordion with Accept/Decline, `+ invite`) and the provider version (title, description, photos, `Apply`) are **the same endpoint**. The provider simply never receives `applications`.

### 6.5 Repository (Prisma only)

```js
// src/repositories/posts.js
import prisma from '../config/DBconnection.js';
import { toPage } from '../utils/pagination.js';

const postInclude = { trades: true, photos: true };

export const findById = (post_id, db = prisma) =>
  db.jobPost.findUnique({ where: { post_id }, include: postInclude });

export const list = async ({ postedBy, statuses, trade, city, minBudget, maxBudget, q, sort, page, limit }) => {
  const where = {
    ...(postedBy && { posted_by: postedBy }),
    ...(statuses && { status: { in: statuses } }),
    ...(trade && { trades: { some: { type: trade } } }),
    ...(city && { location: { contains: city, mode: 'insensitive' } }),
    ...((minBudget || maxBudget) && { budget: { gte: minBudget, lte: maxBudget } }),
    ...(q && { OR: [{ title: { contains: q, mode: 'insensitive' } }, { description: { contains: q, mode: 'insensitive' } }] }),
  };
  const [items, total] = await prisma.$transaction([
    prisma.jobPost.findMany({ where, include: postInclude, orderBy: sortToOrderBy(sort), ...toPage({ page, limit }) }),
    prisma.jobPost.count({ where }),
  ]);
  return { items, total };
};
```

The service merges the policy scope with the user's filters. **The scope always wins** (a client cannot pass `postedBy` of someone else):

```js
export const listPosts = async (viewer, query) => {
  const { items, total } = await postRepo.list({ ...query, ...postScopeFor(viewer) });
  return { items, meta: pageMeta(query, total) };
};
```

### 6.6 Per-module checklist

- [ ] `validations/<module>Validator.js` (reuse `common.js`)
- [ ] `policies/<module>.js` + transitions entry
- [ ] `repositories/<module>.js` (every write accepts `db = prisma`)
- [ ] `services/<module>.js` (policy checks, side effects, notifications)
- [ ] `controllers/<module>.js` (thin)
- [ ] `routes/<module>.js` + mount in `app.js`
- [ ] `docs/yaml/<module>.yaml`
- [ ] `tests/unit/<module>Policy.test.js`, `<module>Service.test.js`, `<module>Routes.test.js`

---

## 7. Modules & Endpoints

All paths are under `/api/v1`. All routes require `verifyAuth` unless marked 🌐.
"Who" is the **route-level** check; the **Rules** column is enforced by the service and policy.

### 7.1 Users: `/users` (profile & settings for every role)

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `GET /auth/me` *(existing, reused)* | any | Common user fields + role block: `provider` (type, trades, subtype, doc_status, avg_rating) or `admin_role`. Phase 1 only adds `avg_rating` and `created_at` to its select; there is **no** `GET /users/me` (it would duplicate this endpoint). |
| `PATCH /users/me` | any | `fname, lname, email, phone_num, city, area, street, preferred_lang`. Uniqueness check reused from auth (`assertUserIsNew`, which should be moved to a shared place or exported). |
| `POST /auth/change-password` *(existing, reused)* | any | Already verifies the old password, revokes all refresh tokens and clears the cookies. There is **no** `PATCH /users/me/password` (it would duplicate this endpoint). |
| `GET /users` | admin | Users tab: filters `role, status, q`; paginated. |
| `GET /users/:userId` | admin | Full user + role block. |
| `PATCH /users/:userId/status` | admin | `statusBody(UserStatus)`. Moderators can't change admins, and nobody can change their own status. On SUSPENDED/BANNED: revoke tokens and notify. |

> The settings screen's **Reset** button is frontend-only (restores the form to the last `GET /auth/me`). **Save** → `PATCH /users/me`. **Update** → `POST /auth/change-password`.
> Provider settings show extra fields (company name, rep title…). Those are saved by `PATCH /providers/me` (below), so the user fields have **one** endpoint for all roles.

### 7.2 Providers: `/providers` (search, public profile, provider-only profile, docs, portfolio)

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `GET /providers` | any | Search with filters `q, trade, city, type (worker\|contracting_company), minRating, maxHourlyRate`, sort `rating\|hourly_rate\|newest`. **Scope:** non-admins only see `ACTIVE` users with `doc_status = APPROVED`; admins see all and can filter `doc_status` (this is the admin **Docs** tab). Optional `forPost=<postId>`: adds `alreadyInvited` / `alreadyApplied` to each item and `permissions.canInvite` for the owning client (the "+" buttons in the invite screen). |
| `GET /providers/:providerId` | any | Public profile: name, city, description, trades, subtype info, avg_rating, portfolio. Email/phone only for self, admin, or a client with a contract with this provider. `permissions: { canEdit, canInvite, canChat, canVerify }`. |
| `PATCH /providers/me` | provider | `description`, `trades` (replace the set in one transaction), worker fields **or** company fields depending on the existing subtype. Validator built from the signup schemas with `.partial()` so the rules are not duplicated. |
| `GET /providers/:providerId/docs` | admin | Returns metadata + an authorised download URL (docs live in the private Neon bucket, see [§11](#11-file-uploads)). |
| `POST /providers/me/docs` | provider | Multipart upload. If `doc_status` is `REJECTED`, reset it to `PENDING`. |
| `DELETE /providers/me/docs/:docId` | provider | Only while status ≠ `APPROVED`. |
| `PATCH /providers/:providerId/doc-status` | admin | `statusBody(ProviderDocStatus)`. Set `verified_by_admin_id`, `verified_at`, notify provider (`DOC_STATUS`). |
| `GET /providers/:providerId/portfolio` | any | Portfolio items with images (through `ContractPortfolio → Contract → Application.provider_id`). |
| `POST /providers/me/portfolio` | provider | `{ contract_id, title, description }` + images. Contract must be the provider's and `COMPLETED`, one per contract (unique). |
| `PATCH /providers/me/portfolio/:pid`, `DELETE /providers/me/portfolio/:pid` | provider | Owner only. |
| `POST /providers/me/portfolio/:pid/images`, `DELETE /providers/me/portfolio/:pid/images/:imageId` | provider | Owner only. Add images (at most 10 per item in total) or remove one. |

**Profile management (incl. portfolio)** = `GET /auth/me` + `PATCH /users/me` + `PATCH /providers/me` + portfolio endpoints.
**Verified provider**: `doc_status === 'APPROVED'`. Unverified providers can log in, edit their profile and upload docs, but **cannot apply**, cannot appear in search, and cannot accept invitations.

### 7.3 Posts: `/posts`

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `POST /posts` | client | `title, description, property_type, property_space, location, budget, trades: [{ type, count }]` + up to 10 photos. Nested create in one Prisma call (same style as `createProvider`). |
| `GET /posts` | any | **Scoped**: client → own posts ("My posts"); provider → `OPEN` posts (job search: `q, trade, city, minBudget, maxBudget, property_type, sort`); admin → all, filter by `status` (Posts tab). |
| `GET /posts/recommended` | provider | `OPEN` posts whose trades overlap the provider's trades, excluding posts already applied to. Ranked in the service: +2 same city, +1 per matching trade, then newest. Limit 20. |
| `GET /posts/:postId` | any | Shared screen ([§8.1](#81-post-details)). |
| `PATCH /posts/:postId` | client | Owner, status `OPEN`, and no accepted application. |
| `PATCH /posts/:postId/status` | client, admin | Through `transitions.jobPost`. Owner `CANCELLED` → all `PENDING` applications become `REJECTED` and `PENDING` invitations are deleted (notify the affected providers). Admin `BANNED` → same + notify owner (`POST_STATUS`). |
| `POST /posts/:postId/photos`, `DELETE /posts/:postId/photos/:photoId` | client | Owner, post `OPEN`. |

> We don't delete posts: applications cascade from posts, but contracts are `onDelete: Restrict`, so deleting a post with a contract would fail anyway. Use `CANCELLED`.

### 7.4 Invitations: `/invitations` (+ creation nested under posts)

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `POST /posts/:postId/invitations` | client | Owner, post `OPEN`, provider verified & `ACTIVE`, not already invited/applied (`@@unique([post_id, provider_id])` also guards this → P2002 → 409). Notify provider (`NEW_INVITATION`). |
| `GET /invitations` | client, provider, admin | **Scoped**: provider → received; client → sent; admin → all. Filter `status`. |
| `PATCH /invitations/:invId/status` | provider | Only `DECLINED` (`transitions.invitation`). Notify client. |
| `DELETE /invitations/:invId` | client | Owner may cancel while `PENDING` (the enum has no CANCELLED). |

**Accepting an invitation = applying.** There is no separate "accept invitation" flow. When a provider calls `POST /posts/:postId/applications`, the applications service checks for a `PENDING` invitation for the same `(post, provider)`, and in the same transaction sets it to `ACCEPTED`. No link row is needed: the invitation and its application share the same `(post_id, provider_id)`, so either one finds the other with a lookup on that pair. This removes a whole duplicate code path.

### 7.5 Applications: `/applications` (+ creation nested under posts)

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `POST /posts/:postId/applications` | provider | Provider verified, post `OPEN`, not already applied. Body: `bid, message, start_date, duration, milestones: [{ title, description, amount, due_date }]` (≥ 1 milestone; zod `.refine`: sum of amounts = bid, due dates ≥ start_date). One transaction: application + milestones (`PENDING`) + matching `PENDING` invitation → `ACCEPTED` (if any). Notify the post owner (`NEW_APPLICATION`). |
| `GET /applications` | any | **Scoped**: provider → own; client → applications on own posts; admin → all. Filters `status, postId`. |
| `GET /applications/:appId` | any | Visible to the applicant, the post owner and admins (else 404). Includes milestones. |
| `PATCH /applications/:appId` | provider | Edit bid, message, dates or milestones while `PENDING` (replace milestones in one transaction). |
| `PATCH /applications/:appId/status` | client, provider, admin | Through `transitions.application`; actor = `owner` / `applicant` / `admin`. |

**Side effects of `changeStatus`** (same code for client and admin):

| → Status | Side effects (one transaction) |
|---|---|
| `ACCEPTED` | Create `Contract { app_id, status: ACTIVE }`. Post → `IN_PROGRESS` if it is `OPEN`. Notify provider. Other applications are **not** auto-rejected, because a post can need several trades (`JobPostTrade.count`). The client closes the post when it is fully staffed. |
| `REJECTED` | Notify provider. |
| `WITHDRAWN` | Notify client. |

### 7.6 Contracts & milestones: `/contracts`

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `GET /contracts` | any | **Scoped** (client: own posts; provider: own applications; admin: all). Filter `status`. Each item: post title, counterpart name, progress (`completed/total` milestones). This is the contracts dropdown in the provider sketch. |
| `GET /contracts/:contractId` | any | Shared screen ([§8.2](#82-contract-details)). |
| `PATCH /contracts/:contractId/status` | admin | `TERMINATED` / force `COMPLETED`. Notify both parties. |
| `PATCH /contracts/:contractId/milestones/:milestoneId/status` | client, provider, admin | Through `transitions.milestone`; actor = `client` (post owner) / `provider` (applicant) / `admin`. |
| `POST /contracts/:contractId/review` | client | See [§7.8](#78-reviews-reviews). |

**Milestone side effects:**

| → Status | Meaning in UI | Side effects |
|---|---|---|
| `IN_PROGRESS` | "Not yet" (started) | Notify client. |
| `SUBMITTED` | Provider pressed **✓ Done** | Notify client to confirm. |
| `REJECTED` | Client says not done | Notify provider (with `reason`). |
| `COMPLETED` | Client confirmed | Create `Payment { milestone_id, fee_percent: PLATFORM_FEE_PERCENT, status: UNPAID }`, notify provider (milestone confirmed) and client (payment due). If **all** milestones of the contract are `COMPLETED`, set contract `COMPLETED` and notify both (client can now review). If all contracts of the post are completed, set post `COMPLETED`. |

Milestones only change while the contract is `ACTIVE` (checked in the service before `assertTransition`).

### 7.7 Payments: `/payments`

For each completed milestone the **client** pays everything to the platform: the milestone amount (the provider's payment) **plus** the platform fee (`fee_percent` of the amount). The client uploads a proof-of-payment image and an **admin** verifies it. The platform then pays the provider itself. All real money moves **outside the app**; the app only tracks proofs and statuses.

**A payment exists only for a `COMPLETED` milestone.** The `Payment` row is created in the same transaction that moves the milestone `SUBMITTED → COMPLETED` (client confirmation, see [§7.6](#76-contracts--milestones-contracts)). Before that, the milestone's `payment` is `null` and there is nothing to pay or upload. There is no endpoint that creates a payment directly.

Amounts are computed, not stored: `fee_amount = amount × fee_percent / 100`, `total_amount = amount + fee_amount` (what the client must pay).

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `GET /payments` | any | **Scoped** (client: on own contracts; provider: on own contracts, read-only; admin: all = Payments tab). Filter `status`. Each item includes `milestone.amount` and the computed `fee_amount` and `total_amount`. |
| `POST /payments/:paymentId/verification` | client | Contract owner only. Upload one image. Status must be `UNPAID` or `REJECTED` → `PENDING_VERIFICATION` (`system` transition). Notify admins? Not needed: the admin tab lists `PENDING_VERIFICATION`. |
| `GET /payments/:paymentId/verification` | client (own) / admin | `302` redirect to a short-lived presigned URL for the private Neon object. |
| `PATCH /payments/:paymentId/status` | admin | `COMPLETED` / `REJECTED` via `transitions.payment`. Set `approved_by_admin_id` and, from Phase 8, `paid_at` (cleared again if the payment is later rejected). Notify client (approved / rejected with `reason`). On `COMPLETED`, also notify provider that the payment was received and the platform will pay them. |

### 7.8 Reviews: `/reviews`

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `POST /contracts/:contractId/review` | client | Contract owner, contract `COMPLETED`, one per contract (`contract_id @unique` → 409). `rating 1–5`, `comment`. In one transaction: create review, then **recompute `providers.avg_rating`** from published reviews (`aggregate _avg`). Notify provider. |
| `GET /reviews` | any | Filter `providerId`. Non-admins only get `PUBLISHED`. Used by the provider profile and the provider's contract screen ("view reviews"). Admins see all = Reviews tab. |
| `PATCH /reviews/:reviewId` | client | Author edits own review → recompute rating. |
| `PATCH /reviews/:reviewId/status` | admin | `PUBLISHED` ⇄ `UNPUBLISHED` → recompute rating. |

Put the rating recompute in **one** function (`reviewService.recomputeProviderRating(providerId, tx)`) called from all three write paths.

### 7.9 Chats: `/chats`

| Method & Path | Who | Rules / Side effects |
|---|---|---|
| `GET /chats` | client, provider | My chats with counterpart summary, last message, unread count. |
| `POST /chats` | client, provider | Open-or-get: client sends `{ provider_id }`, provider sends `{ client_id }`; `@@unique([client_id, provider_id])` makes it idempotent (`upsert`). **Rule:** a client can open a chat with any verified provider. A provider can only open a chat with a client they have an application or invitation with (prevents spam). |
| `GET /chats/:chatId/messages` | participant | Cursor pagination: `?before=<sent_at>&limit=30`. Non-participants get 404. |
| `POST /chats/:chatId/messages` | participant | `{ content }`. Notify the counterpart (`NEW_MESSAGE`) only if they have no unread `NEW_MESSAGE` notification for this chat yet, which avoids one notification per message. |
| `PATCH /chats/:chatId/read` | participant | Set `read_at` on the counterpart's unread messages and mark the related notifications read. |

**Real-time later, without rewriting:** start with REST + polling. To add Socket.IO later, the socket handler calls the **same** `chatService.sendMessage(viewer, chatId, content)` and then emits to the room. No logic is duplicated.

### 7.10 Notifications: `/notifications`

| Method & Path | Who | Rules |
|---|---|---|
| `GET /notifications` | any | Mine only (`recipient_id = viewer`), filter `status`, newest first, paginated. |
| `GET /notifications/unread-count` | any | For the bell badge. |
| `PATCH /notifications/:notificationId/read` | any | Owner only (else 404). |

### 7.11 Admin-only: `/admin`

| Method & Path | Who | Rules |
|---|---|---|
| `GET /admin/admins` | super admin | List admins with roles. |
| `POST /admin/admins` | super admin | Create `User` + `Admin { role }` in one nested create (reuse `buildUserData` / `assertUserIsNew` from auth, so move them to a shared helper or export them). |
| `PATCH /admin/admins/:adminId/role` | super admin | Change role. A super admin can't demote themselves if they're the last super admin (count check → 409). |
| `GET /admin/stats` | super admin | `?from&to`. Counts of users by role and status, posts by status, applications and acceptance rate, contracts by status, payments by status, average rating, pending docs. Financial stats: total collected, provider payouts, total and outstanding platform revenue (the fees), average revenue per milestone / contract / month, average contract value, and a month-by-month breakdown by `payments.paid_at`, calculated by stored procedures in the database. Queries in `repositories/stats.js`. |
| `GET /admin/reports/:type` | super admin | `type ∈ users \| posts \| contracts \| payments`, `?from&to&format=json\|csv`. Reuses the same repo queries as stats/lists. CSV is built in the controller (HTTP concern). |

**The admin dashboard tabs reuse the shared endpoints:**

| Tab (sketch) | Endpoint(s) |
|---|---|
| Posts | `GET /posts`, `GET /posts/:id`, `PATCH /posts/:id/status` |
| Payments | `GET /payments?status=PENDING_VERIFICATION`, `GET /payments/:id/verification`, `PATCH /payments/:id/status` |
| Reviews | `GET /reviews`, `PATCH /reviews/:id/status` |
| Docs | `GET /providers?doc_status=PENDING`, `GET /providers/:id/docs`, `PATCH /providers/:id/doc-status` |
| Users | `GET /users`, `GET /users/:id`, `PATCH /users/:id/status` |
| 👤 (profile) | `GET /auth/me`, `PATCH /users/me`, `POST /auth/change-password` |
| Stats (super admin only) | `GET /admin/stats`, `GET /admin/reports/:type` |

The frontend hides the Stats tab when `GET /auth/me` returns `admin_role !== 'SUPER_ADMIN'`, and the backend enforces it with `requireAdminRole(SUPER_ADMIN)`.

---

## 8. Shared Screens: one endpoint, different permissions

### 8.1 Post details

`GET /posts/:postId`

| Viewer | Gets | `permissions` (typical) |
|---|---|---|
| Client (owner) | post, `applications[]` (with provider summary + milestones), `invitations[]` | `canEdit`, `canInvite`, `canViewApplications`, `allowedStatuses: ['CANCELLED']` |
| Other client | **404** | — |
| Provider | post, `myApplication`, `myInvitation` | `canApply` (open + verified + not applied), `canWithdraw` |
| Admin | everything the owner gets | `canViewApplications`, `allowedStatuses: ['BANNED']` |

Each application in the owner's list carries its own permissions from `applicationPermissions(viewer, app)` → `{ canAccept, canDecline }`. These drive the green **Accept** and red **Decline** buttons in the sketch.

### 8.2 Contract details

`GET /contracts/:contractId` (non-participants get 404)

```json
{
  "contract": { "c_id": "...", "status": "ACTIVE", "created_at": "..." },
  "post": { "post_id": "...", "title": "..." },
  "counterpart": { "u_id": "...", "name": "...", "phone_num": "...", "role": "provider" },
  "application": { "bid": "12000.00", "start_date": "...", "duration": "3 weeks" },
  "milestones": [
    {
      "m_id": "...", "title": "Ms1", "amount": "4000.00", "status": "COMPLETED",
      "payment": { "p_id": "...", "status": "UNPAID", "fee_amount": "400.00", "total_amount": "4400.00" },
      "permissions": { "allowedStatuses": [], "canUploadPayment": true }
    },
    {
      "m_id": "...", "title": "Ms2", "amount": "8000.00", "status": "SUBMITTED",
      "payment": null,
      "permissions": { "allowedStatuses": ["COMPLETED", "REJECTED"], "canUploadPayment": false }
    }
  ],
  "review": null,
  "permissions": { "canReview": false, "canChat": true, "canChangeStatus": false }
}
```

| Viewer | Milestone actions | Contract actions |
|---|---|---|
| Client | Approve / reject `SUBMITTED` milestones, upload payment proof for `UNPAID`/`REJECTED` payments | Review when `COMPLETED`, chat |
| Provider | Start / mark **Done**, sees payment status and the review | Chat |
| Admin | Any milestone transition in the table | Terminate / complete |

`counterpart` is computed by the service: the provider for a client viewer and the client for a provider viewer. The frontend renders "the other party" without knowing roles.

### 8.3 Provider profile

`GET /providers/:providerId` (+ `GET /providers/:providerId/portfolio`, `GET /reviews?providerId=`)

| Viewer | Extra |
|---|---|
| The provider themself | contact info, `doc_status`, `canEdit` |
| Client | `canInvite` (needs `forPost`), `canChat`, contact info only if they share a contract |
| Admin | contact info, docs link, `canVerify` |

### 8.4 Settings

One screen per role, same endpoints: `GET /auth/me`, `PATCH /users/me`, `POST /auth/change-password`. Providers additionally see the provider block from `GET /auth/me` and save it with `PATCH /providers/me`.

### 8.5 Chat

Same endpoints for client and provider. Each message carries `isMine` (computed from `sender_id === viewer.u_id`), so the UI doesn't need role logic.

---

## 9. Status Lifecycles

### 9.1 Hiring flow (end to end)

```mermaid
flowchart LR
  A[Client creates post<br/>JobPost OPEN] --> B{Provider finds it}
  B -- search / recommended --> C[Provider applies<br/>Application PENDING<br/>+ milestones PENDING]
  A -- client invites --> I[Invitation PENDING]
  I -- provider applies --> C
  I -- provider declines --> ID[Invitation DECLINED]
  C -- client accepts --> D[Application ACCEPTED<br/>Contract ACTIVE<br/>Post IN_PROGRESS]
  C -- client declines --> CR[Application REJECTED]
  C -- provider withdraws --> CW[Application WITHDRAWN]
  D --> E[Milestone IN_PROGRESS → SUBMITTED ✓ Done]
  E -- client confirms --> F[Milestone COMPLETED<br/>Payment UNPAID]
  E -- client rejects --> ER[Milestone REJECTED] --> E
  F -- client pays amount + fee,<br/>uploads proof --> G[Payment PENDING_VERIFICATION]
  G -- admin approves --> H[Payment COMPLETED<br/>platform pays provider outside app]
  G -- admin rejects --> GR[Payment REJECTED] --> G
  F -- last milestone --> K[Contract COMPLETED]
  K --> R[Client writes review<br/>avg_rating recomputed]
```

### 9.2 One status function per entity

```js
// src/services/applications.js
export const changeStatus = async (viewer, appId, { status, reason }) => {
  const app = await applicationRepo.findWithPost(appId);
  if (!app || !canViewApplication(viewer, app)) throw new NotFoundError('Application');

  const actor = relationToApplication(viewer, app); // 'owner' | 'applicant' | 'admin'
  assertTransition('application', app.status, status, actor);

  return runInTransaction(async (tx) => {
    const updated = await applicationRepo.updateStatus(appId, status, tx);
    await SIDE_EFFECTS[status]?.(app, { viewer, reason, tx });
    return updated;
  });
};

const SIDE_EFFECTS = {
  ACCEPTED: async (app, { tx }) => {
    await contractRepo.create({ app_id: app.app_id }, tx);
    if (app.jobPost.status === 'OPEN') await postRepo.updateStatus(app.post_id, 'IN_PROGRESS', tx);
    await notificationService.notify({ recipientId: app.provider_id, type: 'APPLICATION_STATUS',
      message: `Your application for "${app.jobPost.title}" was accepted`, link: `/contracts/...` }, tx);
  },
  REJECTED: async (app, { reason, tx }) => { /* notify provider */ },
  WITHDRAWN: async (app, { tx }) => { /* notify client */ },
};
```

Race safety: inside the transaction, update with a status guard (`updateMany({ where: { app_id, status: 'PENDING' } })`) and treat `count === 0` as 409. This is the same technique `rotateRefreshToken` already uses.

---

## 10. Notifications

`src/services/notifications.js` exposes one function that every other service calls **inside its own transaction**:

```js
export const notify = ({ recipientId, type, message, link, attachTo }, db) =>
  notificationRepo.create({ recipient_id: recipientId, type, message, link, attachTo }, db);
// attachTo (optional): { model: 'jobApplication', id } → also sets that row's noti_id
```

| Event | Recipient | Type |
|---|---|---|
| New application | post owner (client) | `NEW_APPLICATION` |
| Application accepted / rejected | provider | `APPLICATION_STATUS` |
| Application withdrawn | client | `APPLICATION_STATUS` |
| New invitation | provider | `NEW_INVITATION` |
| Invitation declined / accepted (by applying) | client | `INVITATION_STATUS` |
| Milestone in progress / submitted | client | `MILESTONE_STATUS` |
| Milestone completed / rejected | provider | `MILESTONE_STATUS` |
| Payment due (milestone completed) | client | `PAYMENT_STATUS` |
| Payment approved / rejected | client | `PAYMENT_STATUS` |
| Payment approved (platform will pay you) | provider | `PAYMENT_STATUS` |
| Docs approved / rejected | provider | `DOC_STATUS` |
| Review written | provider | `NEW_REVIEW` |
| New chat message (first unread) | counterpart | `NEW_MESSAGE` |
| Account suspended / banned / reactivated | that user | `ACCOUNT_STATUS` (they see it after logging back in) |
| Post banned / cancelled | post owner (banned) · pending applicants (both) | `POST_STATUS` |

Rule: **services notify, controllers never do.** Because status changes have one function each ([Rule 5](#rule-5-one-status-change-function-per-entity)), every notification is sent from exactly one place.

---

## 11. File Uploads

New dependencies: `multer`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`. Create one middleware and one storage helper used by every module. **All files are stored in [Neon Object Storage](https://neon.com/docs/storage/overview)** (S3-compatible, inside the Neon project). Full setup, environment variables and rules are in [Phase 0 §4.4](phases/phase-0-foundations.md#44-file-storage-neon-object-storage).

```js
// src/middlewares/uploadMiddleware.js
import multer from 'multer';
import { AppError } from '../utils/customError.js';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const DOC_TYPES = [...IMAGE_TYPES, 'application/pdf'];

const make = (types, maxMb) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxMb * 1024 * 1024 },
    fileFilter: (req, file, cb) =>
      types.includes(file.mimetype) ? cb(null, true) : cb(new AppError('Unsupported file type', 400)),
  });

export const uploadImages = (field, maxCount = 10) => make(IMAGE_TYPES, 5).array(field, maxCount);
export const uploadImage = (field) => make(IMAGE_TYPES, 5).single(field);
export const uploadDocs = (field, maxCount = 5) => make(DOC_TYPES, 10).array(field, maxCount);
```

```js
// src/utils/storage.js: the only module that talks to Neon Object Storage (client in src/config/storage.js)
export const saveFile = async (buffer, { folder, originalName, mimeType, visibility }) => { /* PutObject → { key } */ };
export const deleteFile = async (key, visibility) => { /* DeleteObject, never throws */ };
export const publicUrl = (key) => `${process.env.AWS_ENDPOINT_URL_S3}/${process.env.STORAGE_PUBLIC_BUCKET}/${key}`;
export const signedReadUrl = async (key) => { /* presigned GET on the private bucket, short TTL */ };
```

| File | Endpoint | Neon bucket |
|---|---|---|
| Post photos | `POST /posts`, `POST /posts/:id/photos` | `shatably-public` (`public_read`) |
| Portfolio images | `POST /providers/me/portfolio`, `POST /providers/me/portfolio/:pid/images` | `shatably-public` (`public_read`) |
| Provider verification docs | `POST /providers/me/docs` | `shatably-private`: only via the policy-checked `GET …/docs/:docId/file` → `302` to a presigned URL |
| Payment verification image | `POST /payments/:id/verification` | `shatably-private`: only via `GET /payments/:id/verification` → `302` to a presigned URL |

Nothing is written to the server's disk and Express serves no files. DB columns store the **object key**, never a full URL, because every Neon branch has its own storage endpoint. Uploads stay server-side (memory buffer → validation → policy checks → `saveFile`). Neon credentials go in `.env` (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`) plus `STORAGE_PUBLIC_BUCKET`, `STORAGE_PRIVATE_BUCKET`, `STORAGE_SIGNED_URL_TTL_SECONDS`.
Multipart bodies arrive as strings, so validators for upload routes must coerce (`z.coerce.number()`, `JSON.parse` for `trades` via `z.preprocess`). This is the same technique `hourly_rate` already uses in `authValidator.js`.
Add `multer` errors (`LIMIT_FILE_SIZE`, …) as a new normalizer in `errorHandlingMiddleware.js` → 400.

---

## 12. Screen → Endpoint Map

From the wireframes:

| Screen (sketch) | Role | Endpoints |
|---|---|---|
| Header: 🔔 bell | all | `GET /notifications/unread-count`, `GET /notifications`, `PATCH /notifications/:id/read` |
| Header: 🏳 chat icon → Chats list | client, provider | `GET /chats`, `GET /chats/:id/messages`, `POST /chats/:id/messages`, `PATCH /chats/:id/read` |
| Header: contracts icon → Contract1 / Contract2 with Ms1 ✓Done | provider (client via its own link) | `GET /contracts`, `GET /contracts/:id`, `PATCH /contracts/:id/milestones/:mid/status` |
| Header: 👤 → Settings / Logout | all | `GET /auth/me`, `PATCH /users/me`, `POST /auth/change-password`, (`PATCH /providers/me`), `POST /auth/logout` |
| Client home "My posts" | client | `GET /posts` (scoped to own) |
| Post details + Applications (Accept / Decline) | client | `GET /posts/:id`, `PATCH /applications/:id/status` |
| `+ invite` → Providers (Filter / Sort, + per row) | client | `GET /providers?forPost=:id&...`, `POST /posts/:id/invitations` |
| Provider home "Posts" | provider | `GET /posts` (open) and `GET /posts/recommended` |
| Post details + Apply | provider | `GET /posts/:id`, `POST /posts/:id/applications` |
| My invitations | provider | `GET /invitations`, `PATCH /invitations/:id/status`, apply via `POST /posts/:id/applications` |
| Payment proof upload | client | `GET /payments`, `POST /payments/:id/verification` |
| Review | client | `POST /contracts/:id/review`; provider reads `GET /reviews?providerId=me` |
| Admin tabs | admins | see [§7.11](#711-admin-only-admin) |

---

## 13. Implementation Order

Each phase is usable on its own, and later phases only add to earlier ones. Each phase has a detailed, step-by-step plan in [`phases/`](phases/) that follows [ImplementationRules.md](ImplementationRules.md).

| Phase | Work | Depends on |
|---|---|---|
| [**0. Foundations**](phases/phase-0-foundations.md) | Migration ([§4](#4-required-schema-changes-one-migration)) · seed super admin · `utils/constants.js`, `utils/pagination.js`, `validations/common.js` (move shared fields out of `authValidator.js`) · `repositories/transaction.js` · `policies/transitions.js` · `requireAdminRole`, `resolveMe` · `services/notifications.js` + repo · `uploadMiddleware.js` + `utils/storage.js` | — |
| [**1. Profiles**](phases/phase-1-profiles.md) | Users module (`PATCH /users/me`, admin user list/status; reuses `GET /auth/me` and `POST /auth/change-password`) · Providers module (search, profile, `PATCH /providers/me`, docs + doc-status) | 0 |
| [**2. Posts**](phases/phase-2-posts.md) | Posts module incl. photos, scoped list, recommended | 1 |
| [**3. Hiring**](phases/phase-3-hiring.md) | Invitations + Applications (apply also accepts a pending invitation, status changes → contract creation) | 2 |
| [**4. Delivery**](phases/phase-4-delivery.md) | Contracts + milestones (status machine, payment row creation, auto-complete) | 3 |
| [**5. Money**](phases/phase-5-money.md) | Payments (upload proof, admin verify) | 4 |
| [**6. Trust**](phases/phase-6-trust.md) | Reviews (+ rating recompute) · Portfolio | 4 |
| [**7. Communication**](phases/phase-7-communication.md) | Notifications endpoints · Chats | 0 (notifications), 1 (chats) |
| [**8. Admin**](phases/phase-8-admin.md) | `/admin/admins`, `/admin/stats`, `/admin/reports` | all |

Phase 7 can run in parallel with phases 2–6 if the team splits work.

---

## 14. Testing Strategy

Follow the existing `node:test` + `mock.module` setup ([tests/unit/authService.test.js](../../tests/unit/authService.test.js)).

| Layer | What to test | How |
|---|---|---|
| **Policies** (highest value) | Every row of the permission matrix and every transition in `TRANSITIONS`, with each actor | Pure functions, no mocks. A table-driven test per policy file. |
| **Services** | Not found → 404, hidden → 404, wrong actor → 403, wrong state → 409, side effects called (contract created, notification sent, rating recomputed) | Mock repositories and `transaction.js` (`runInTransaction: (fn) => fn({})`). |
| **Routes** | Wiring: `verifyAuth`, `allowedTo`, `requireAdminRole`, validation 400s | Same style as `authRoutes.test.js`. |
| **Integration** | The full hiring flow from [§9.1](#91-hiring-flow-end-to-end) against the test DB | `tests/integration/hiringFlow.integration.test.js` |
| **Swagger** | Each new `docs/yaml/<module>.yaml` parses | `swagger.test.js` already loads `docs/yaml/**/*.yaml`. |

---

## 15. Business Rules

These rules are confirmed and the rest of this plan follows them:

1. **Payments**: the client pays everything (the provider's milestone amount **plus** the platform fee) and uploads the proof. We assume the client pays the platform, and the platform pays the provider itself. All actual payments happen outside the app; the app only tracks proofs and statuses.
2. **Milestone "done"** requires client confirmation (`SUBMITTED` → `COMPLETED`).
3. **Multiple hires per post**: accepting one application does not reject the others, because posts can need several trades. The client closes the post manually.
4. **Moderators cannot change other admins' status**, and only super admins can manage admins.
5. **Chat initiation**: clients can message any verified provider; providers can only message clients they have an application or invitation with.
6. **Admins cannot read chats at all** (privacy). No admin role, moderator or super admin, can see chats or messages; `chatScopeFor` has no admin scope.
7. **Portfolio items come from completed contracts** only (through `ContractPortfolio`).
8. **Unverified providers** (`doc_status ≠ APPROVED`) are hidden from search and cannot apply. They can still edit their profile and upload docs.
