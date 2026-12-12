# Phase 1 — Profiles (Users & Providers)

| | |
|---|---|
| **Depends on** | [Phase 0](phase-0-foundations.md) |
| **Unlocks** | Phase 2 (posts need verified providers), Phase 7 (chats need provider lookups) |
| **Main plan** | [§7.1 Users](../features_implementation_plan.md#71-users-users-profile--settings-for-every-role) · [§7.2 Providers](../features_implementation_plan.md#72-providers-providers-search-public-profile-provider-only-profile-docs-portfolio) · [§8.3 Provider profile](../features_implementation_plan.md#83-provider-profile) · [§8.4 Settings](../features_implementation_plan.md#84-settings) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) |

Two modules: **users** (settings for every role + the admin Users tab) and **providers** (search, public profile, provider-only profile, verification docs + the admin Docs tab). Portfolio endpoints belong to [Phase 6](phase-6-trust.md).

---

## 1. Scope

| Module | Endpoints |
|---|---|
| users | `PATCH /users/me`, `GET /users`, `GET /users/:userId`, `PATCH /users/:userId/status` |
| providers | `GET /providers`, `GET /providers/:providerId`, `PATCH /providers/me`, `GET /providers/:providerId/docs`, `GET /providers/:providerId/docs/:docId/file`, `POST /providers/me/docs`, `DELETE /providers/me/docs/:docId`, `PATCH /providers/:providerId/doc-status` |
| auth (extend) | `GET /auth/me` returns `avg_rating` and `created_at` too |

### Reuse decisions (ImplementationRules §1: no duplicate endpoints)

| Settings need | Endpoint | Why |
|---|---|---|
| Read my profile | **`GET /auth/me`** (existing) | It already returns the user, `role`, the `provider` block and `admin_role`. A `GET /users/me` would duplicate it. Extend its select with `avg_rating` and `created_at`. |
| Change my password | **`POST /auth/change-password`** (existing) | It already verifies the old password, revokes all sessions and clears cookies. A `PATCH /users/me/password` would duplicate it. |
| Edit my user fields | `PATCH /users/me` (new) | Doesn't exist yet. |
| Edit provider fields | `PATCH /providers/me` (new) | Provider-only data lives in the providers module. |

**Deferred extensions (added by the phase that owns the data):**

| Feature | Phase |
|---|---|
| `GET /providers?forPost=` (`alreadyInvited`, `alreadyApplied`, `canInvite`) | [Phase 3](phase-3-hiring.md) |
| Contact info for "a client with a contract with this provider" | [Phase 4](phase-4-delivery.md) |
| `permissions.canChat` | [Phase 7](phase-7-communication.md) |
| Portfolio in the profile | [Phase 6](phase-6-trust.md) |

---

## 2. Discovery & Reuse

- `services/accounts.js` (Phase 0): `assertUserIsNew(..., { excludeUserId })`, `formatProviderProfile`.
- `repositories/auth.js`: `revokeAllUserTokens` (status changes), `publicUserSelect` (export it and reuse it, don't redefine).
- `validations/common.js`: `userProfileFields`, `providerProfileFields`, `workerFields`, `companyFields`, `uuidParams`, `paginationQuery`, `statusBody`, `sortField`.
- `policies/transitions.js`: entities `user` and `providerDocs`.
- `services/notifications.js`: `notify` with `ACCOUNT_STATUS` and `DOC_STATUS`.
- `uploadMiddleware.uploadDocs`; `utils/storage.js` (`saveFile` / `deleteFile` / `signedReadUrl`), with docs in the **private** Neon bucket.
- `requireAdminRole()`, `resolveMe('providerId')`.

---

## 3. Schema

No schema change (Phase 0 added `users.created_at`).

---

## 4. Repositories

### 4.1 `repositories/users.js`

```js
// Projections
import { publicUserSelect } from './auth.js';
const userWithRolesSelect = {
  ...publicUserSelect,
  created_at: true,
  admin: { select: { role: true } },
  client: { select: { u_id: true } },
  provider: { select: { doc_status: true, avg_rating: true } },
};

// Find / List
export const findById = (u_id, db = prisma) => db.user.findUnique({ where: { u_id }, select: userWithRolesSelect });
export const list = async ({ role, status, q, page, limit }) => { /* where + findMany/count in prisma.$transaction([...]) */ };
export const countActiveSuperAdmins = (db = prisma) =>
  db.admin.count({ where: { role: 'SUPER_ADMIN', user: { status: 'ACTIVE' } } });

// Create / Update
export const updateProfile = (u_id, data, db = prisma) => db.user.update({ where: { u_id }, data, select: userWithRolesSelect });
export const updateStatus = (u_id, status, db = prisma) => db.user.update({ where: { u_id }, data: { status }, select: userWithRolesSelect });
```

`list` filters:

- `role` → `{ admin: { isNot: null } }`, `{ client: { isNot: null } }` or `{ provider: { isNot: null } }`
- `status` → exact match
- `q` → `OR` over `fname`, `lname`, `email` and `phone_num`, all `contains` + `mode: 'insensitive'`

Order: `created_at desc`. Paginate with `toPage`.

### 4.2 `repositories/providers.js`

| Function | Prisma |
|---|---|
| `search({ q, trade, city, type, minRating, maxHourlyRate, docStatus, onlyVisible, sort, page, limit })` | `where`: `onlyVisible` → `{ doc_status: 'APPROVED', user: { status: 'ACTIVE' } }`; `docStatus` → exact; `trade` → `trades: { some: { trade } }`; `city` → `user.city contains`; `type` → `worker: { isNot: null }` / `contractingCompany: { isNot: null }`; `minRating` → `avg_rating: { gte }`; `maxHourlyRate` → `worker: { hourly_rate: { lte } }`; `q` → `OR` over `user.fname`, `user.lname`, `description` and `contractingCompany.name`. Order: `rating` → `avg_rating desc`, `hourly_rate` → `worker.hourly_rate asc`, `newest` → `user.created_at desc`. Uses `findMany` + `count` in `prisma.$transaction([])`. |
| `findProfileById(u_id, db)` | `provider.findUnique` with `user` (`publicUserSelect`), `trades`, `worker`, `contractingCompany`. |
| `isVerified(u_id, db)` | `count({ where: { u_id, doc_status: 'APPROVED', user: { status: 'ACTIVE' } } }) > 0`. Reused by Phases 2, 3 and 7. |
| `updateProfile(u_id, { providerData, trades, subtype, subtypeData }, db)` | In one `$transaction` (or the passed `tx`): `provider.update` with `providerData`. If `trades` is given: `providerTrade.deleteMany({ provider_id })` + `createMany`. Then `[subtype].update` with `subtypeData` when it isn't empty. Returns `findProfileById`. |
| `listDocs(provider_id)` / `findDoc(id)` | `providerVerificationDoc.findMany/findUnique`. |
| `createDocs(provider_id, fileUrls, db)` | `createMany`, then return `listDocs`. |
| `deleteDoc(id, db)` | `delete`. |
| `updateDocStatus(u_id, { doc_status, verified_by_admin_id, verified_at }, db)` | Guarded: `updateMany({ where: { u_id, doc_status: from }, data })`. Return `count`. |

---

## 5. Policies

### 5.1 `policies/users.js`

| Function | Rule |
|---|---|
| `relationToUser(viewer, target)` | `'self'` if same id; `'admin'` if `viewer.role === ROLES.ADMIN`; else `'none'`. |
| `assertCanChangeUserStatus(viewer, target)` | `viewer.u_id === target.u_id` → 403 `'You cannot change your own account status'`. Target is an admin and `viewer.adminRole !== SUPER_ADMIN` → 403 `'Only super admins can change an admin account status'`. |

### 5.2 `policies/providers.js`

| Function | Rule |
|---|---|
| `relationToProvider(viewer, provider)` | `'self'` / `'admin'` / `'client'` / `'provider'`. |
| `canViewProvider(viewer, provider)` | `self` or `admin` → true; others → only if `doc_status === 'APPROVED'` and the user is `ACTIVE` (unverified providers are hidden, business rule 8). |
| `canSeeContact(viewer, provider, { hasContract } = {})` | `self` / `admin` → true; `client` → `Boolean(hasContract)` (`hasContract` is filled in Phase 4; `false` until then). |
| `providerPermissions(viewer, provider, ctx)` | `{ canEdit: rel === 'self', canVerify: rel === 'admin', canViewDocs: rel === 'self' \|\| rel === 'admin' }`. Phases 3 and 7 add `canInvite` / `canChat`. |
| `providerScopeFor(viewer)` | Admin → `{}` (may also filter `docStatus`); everyone else → `{ onlyVisible: true }`, which overrides any `docStatus` in the query. |
| `canViewDocs(viewer, providerId)` | Self or admin. |

---

## 6. Services

Logger per module: `logger.child({ layer: 'service', module: 'users' })` and `module: 'providers'`.

### 6.1 `services/users.js`

| Function | Behaviour |
|---|---|
| `updateMe(viewer, body)` | If `email` or `phone_num` is changing: `assertUserIsNew(body, { excludeUserId: viewer.u_id })` (409). Then `userRepo.updateProfile`. Log `info` `{ userId, fields: Object.keys(body) }` `'User profile updated'` (log field names only, never the values). Returns the same shape as `GET /auth/me` (call `authService.getMe` so there is one formatter). |
| `listUsers(viewer, query)` | `{ items, meta: pageMeta(query, total) }`. |
| `getUser(viewer, userId)` | 404 `NotFoundError('User')` if missing. Role block formatted with `resolveUserRole`. |
| `changeStatus(viewer, userId, { status, reason })` | Load the target (404). `assertCanChangeUserStatus`. `assertTransition('user', target.status, status, ACTORS.ADMIN)`. If the target is a super admin being suspended or banned and `countActiveSuperAdmins() === 1` → 409 `'Cannot deactivate the last active super admin'`. Then in `runInTransaction`: `updateStatus`; if the new status ≠ `ACTIVE` → `authRepo.revokeAllUserTokens(userId, tx)`; `notify({ recipientId: userId, type: ACCOUNT_STATUS, message: 'Your account is now <status>' + reason, link: '/settings' }, tx)`. Log `info` `{ adminId, userId, from, to }` `'User status changed'`. |

### 6.2 `services/providers.js`

| Function | Behaviour |
|---|---|
| `searchProviders(viewer, query)` | `providerRepo.search({ ...query, ...providerScopeFor(viewer) })` (**scope wins**). Map each item through `formatProviderProfile` and strip contact fields (search never exposes email/phone). |
| `getProvider(viewer, providerId)` | Load (404). `canViewProvider` false → 404 `NotFoundError('Provider')`. Contact fields only if `canSeeContact`. Returns `{ provider, permissions }`. |
| `updateMyProfile(viewer, body)` | Load own profile to learn the subtype. If the body has worker fields but the user is a company (or the other way round) → 400 `'hourly_rate, availability and experience can only be set for workers'` / `'name, rep_title and found_at can only be set for contracting companies'`. Then `providerRepo.updateProfile`. Log `info` `'Provider profile updated'`. |
| `listDocs(viewer, providerId)` | `canViewDocs` false → 404. Returns metadata: `{ id, uploaded_at, downloadUrl: '/api/v1/providers/<id>/docs/<docId>/file' }`. |
| `getDocFile(viewer, providerId, docId)` | Same check, and the doc must belong to `providerId` (else 404). Returns `signedReadUrl(doc.file_url)` (presigned URL valid `STORAGE_SIGNED_URL_TTL_SECONDS`). |
| `uploadDocs(viewer, files)` | No files → 400 `'Upload at least one document'`. `saveFile(buffer, { folder: STORAGE.FOLDERS.PROVIDER_DOCS, originalName, mimeType, visibility: 'private' })` for each; `file_url` stores the returned **key**. In `runInTransaction`: `createDocs`; if the current status is `REJECTED` → `assertTransition('providerDocs', 'REJECTED', 'PENDING', ACTORS.SYSTEM)` + `updateDocStatus`. If the DB write fails, `deleteFiles(keys, 'private')` (cleanup). Log `info` `{ providerId, count }`. |
| `deleteDoc(viewer, docId)` | Doc must be own (else 404). Provider `doc_status === 'APPROVED'` → 409 `'Verification documents cannot be deleted after approval'`. Delete the row, then `deleteFile(key, 'private')` (after the DB delete succeeds). |
| `changeDocStatus(viewer, providerId, { status, reason })` | Load (404). `assertTransition('providerDocs', from, status, ACTORS.ADMIN)`. Guarded update (count 0 → 409 `'Document status was changed by someone else, reload and try again'`). On `APPROVED` set `verified_by_admin_id = viewer.u_id`, `verified_at = new Date()`. `notify({ type: DOC_STATUS, message, link: '/settings' }, tx)` with `reason` on rejection. Log `info`. |

---

## 7. Validation

### `validations/userValidator.js`

```js
// Params & queries
export const userIdParams = uuidParams('userId');
export const listUsersQuery = paginationQuery.extend({
  role: z.enum(Object.values(ROLES)).optional(),
  status: z.enum(Object.values(UserStatus)).optional(),
  q: optionalText('Search text', 100),
});

// Body
export const updateMeSchema = z.object(userProfileFields).partial().strict()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
export const userStatusSchema = statusBody(UserStatus);
```

`.strict()` makes the request fail with 400 if it includes `password`, `status` or `role`. Password changes go through `/auth/change-password`.

### `validations/providerValidator.js`

```js
export const providerIdParams = uuidParams('providerId');
export const providerDocParams = uuidParams('providerId', 'docId');
export const myDocParams = uuidParams('docId');
export const searchProvidersQuery = paginationQuery.extend({
  q: optionalText('Search text', 100),
  trade: z.enum(Object.values(trade_types)).optional(),
  city: optionalText('City'),
  type: z.enum(['worker', 'contracting_company']).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  maxHourlyRate: z.coerce.number().positive().optional(),
  doc_status: z.enum(Object.values(ProviderDocStatus)).optional(),   // honoured for admins only
  sort: sortField(['rating', 'hourly_rate', 'newest']),
});
export const updateProviderSchema = z.object({
  ...providerProfileFields, ...workerFields, ...companyFields,
}).partial().strict().refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
export const docStatusSchema = statusBody(ProviderDocStatus);
```

---

## 8. Controllers

`controllers/users.js`: `updateMe`, `listUsers`, `getUser`, `changeStatus`, each one line around the service, returning `{ status: 'success', data: { user } }` (lists return `{ status: 'success', data: { items, meta } }`).

`controllers/providers.js`: `searchProviders`, `getProvider`, `updateMyProfile`, `listDocs`, `getDocFile` (→ `res.redirect(302, url)` to the presigned Neon URL), `uploadDocs` (`req.files`), `deleteDoc` (→ `204`), `changeDocStatus`.

No `try/catch`.

---

## 9. Routes & `app.js`

### `routes/users.js` (mount: `app.use('/api/v1/users', userRouter)`)

| Order | Route | Middleware chain | `@access` |
|---|---|---|---|
| 1 | `PATCH /me` | `verifyAuth, validate({ body: updateMeSchema })` | Private (Authenticated) |
| 2 | `GET /` | `verifyAuth, requireAdminRole(), validate({ query: listUsersQuery })` | Private (Admin - Moderator, Super Admin) |
| 3 | `GET /:userId` | `verifyAuth, requireAdminRole(), validate({ params: userIdParams })` | Private (Admin - Moderator, Super Admin) |
| 4 | `PATCH /:userId/status` | `verifyAuth, requireAdminRole(), validate({ params: userIdParams, body: userStatusSchema })` | Private (Admin - Moderator, Super Admin) |

### `routes/providers.js` (mount: `app.use('/api/v1/providers', providerRouter)`)

`router.use(verifyAuth)`. Static `/me…` routes come **before** `/:providerId…`.

| Order | Route | Middleware chain | `@access` |
|---|---|---|---|
| 1 | `PATCH /me` | `allowedTo(ROLES.PROVIDER), validate({ body: updateProviderSchema })` | Private (Provider) |
| 2 | `POST /me/docs` | `allowedTo(ROLES.PROVIDER), uploadDocs('docs', UPLOADS.MAX_DOCS_PER_UPLOAD)` | Private (Provider) |
| 3 | `DELETE /me/docs/:docId` | `allowedTo(ROLES.PROVIDER), validate({ params: myDocParams })` | Private (Provider) |
| 4 | `GET /` | `validate({ query: searchProvidersQuery })` | Private (Authenticated) |
| 5 | `GET /:providerId` | `resolveMe('providerId'), validate({ params: providerIdParams })` | Private (Authenticated) |
| 6 | `GET /:providerId/docs` | `allowedTo(ROLES.PROVIDER, ROLES.ADMIN), resolveMe('providerId'), validate({ params: providerIdParams })` | Private (Provider, Admin) |
| 7 | `GET /:providerId/docs/:docId/file` | same + `providerDocParams` | Private (Provider, Admin) |
| 8 | `PATCH /:providerId/doc-status` | `requireAdminRole(), validate({ params: providerIdParams, body: docStatusSchema })` | Private (Admin - Moderator, Super Admin) |

Every route gets a `/** @desc … @route … @access … */` block (ImplementationRules §6).

### `GET /auth/me` extension

In `repositories/auth.js` `findUserProfileById`: add `created_at: true` to the user select and `avg_rating: true` to the provider select. No route change. Update `auth.yaml` `ProviderProfile` (`avg_rating`, nullable string) and `PublicUser` (`created_at`).

---

## 10. Tests

### Unit

| File | Must cover |
|---|---|
| `userValidator.test.js` | `updateMeSchema`: empty body → 400 message; `password` / `status` rejected (strict); email lowercased; phone regex. `listUsersQuery` coercion and enums. |
| `providerValidator.test.js` | Search query coercion (`minRating` "4.5" → 4.5), bad `sort`, bad `trade`. `updateProviderSchema` duplicates in `trades`; `found_at` in the future. |
| `usersPolicy.test.js` | Self status change → 403; moderator on an admin → 403; super admin on a moderator → allowed; moderator on a client → allowed. |
| `providersPolicy.test.js` | `canViewProvider`: unverified hidden from client/provider, visible to self/admin; suspended hidden. `providerScopeFor` overrides `docStatus` for non-admins. `canSeeContact` matrix. |
| `usersService.test.js` | `updateMe` duplicate email (another user) → 409, same email as own → OK. `changeStatus`: invalid transition 409; last super admin 409; SUSPENDED revokes tokens + notifies in the same `tx`; ACTIVE does not revoke. |
| `providersService.test.js` | Company sending `hourly_rate` → 400. Upload when REJECTED resets to PENDING; upload when APPROVED keeps APPROVED. Delete when APPROVED → 409. Doc status APPROVED sets `verified_by_admin_id` + notifies. Concurrent status change (count 0) → 409. Saved files deleted when the DB write throws. |
| `usersRoutes.test.js` / `providersRoutes.test.js` | No cookie → 401; client on `GET /users` → 403; moderator passes `requireAdminRole()`; invalid UUID → 400; `GET /providers/me` resolves to own id; static routes not shadowed by `/:providerId`. |
| `authService.test.js` | `getMe` includes `avg_rating`. |
| `swagger.test.js` | Add all 12 new paths (method + path). |

### Integration: `profiles.integration.test.js`

1. Sign up a client and a worker. The worker is **absent** from `GET /providers` (PENDING).
2. Worker uploads a PDF → `GET /providers/me/docs` lists it; the client gets 403 (role) and another provider gets 404.
3. Seeded admin approves → worker appears in search; `verified_at` set; a `DOC_STATUS` notification row exists for the worker.
4. Worker `PATCH /providers/me` with new trades → `provider_trades` replaced (not appended).
5. Client `PATCH /users/me` with the worker's email → 409.
6. Admin suspends the client → the client's refresh token is revoked (`POST /auth/refresh` → 401/403) and an `ACCOUNT_STATUS` notification exists.
7. Moderator tries to ban the super admin → 403.

---

## 11. Swagger

- `docs/yaml/users.yaml`: tag **Users**; schemas `UserSummary`, `UserDetail`, `UpdateMeRequest`; list response with `PageMeta`.
- `docs/yaml/providers.yaml`: tag **Providers**; schemas `ProviderCard` (search item, no contact info), `ProviderProfileView` (with `permissions`), `UpdateProviderRequest`, `ProviderDoc`, `DocStatusRequest` (= `StatusChangeRequest` with the `ProviderDocStatus` enum). `multipart/form-data` for `POST /providers/me/docs` (`docs: array of binary`). `GET …/file` returns `302` with a `Location` header (a presigned Neon URL valid for `STORAGE_SIGNED_URL_TTL_SECONDS`).
- Every operation documents `401`/`403`/`404`/`409`/`400` where applicable, using `common.yaml` responses.

---

## 12. Definition of Done

- [ ] No `GET /users/me` or `PATCH /users/me/password` route exists; settings use `GET /auth/me`, `PATCH /users/me`, `POST /auth/change-password` and `PATCH /providers/me`.
- [ ] Unverified or suspended providers never appear in non-admin search results and return 404 on their profile.
- [ ] Docs are stored only in the **private** Neon bucket; they are reachable only through the policy-checked `302` to a short-lived presigned URL; `file_url` stores the object key.
- [ ] Unit + integration + Swagger tests green; `docs/yaml/users.yaml` and `providers.yaml` match the validators.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
