# Phase 2 — Posts

| | |
|---|---|
| **Depends on** | [Phase 1](phase-1-profiles.md) (`providerRepo.isVerified`, provider trades) |
| **Unlocks** | Phase 3 (applications & invitations are nested under posts) |
| **Main plan** | [§6 Module template](../features_implementation_plan.md#6-module-template-worked-example-posts) · [§7.3 Posts](../features_implementation_plan.md#73-posts-posts) · [§8.1 Post details](../features_implementation_plan.md#81-post-details) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) |

The posts module is the worked example in main plan §6, so follow that code. This file lists what to build, in which order, with the exact rules, messages and tests.

---

## 1. Scope

| Method & Path | Who | Summary |
|---|---|---|
| `POST /posts` | client | Create a post with trades + up to 10 photos |
| `GET /posts` | any | Scoped list: client → own; provider → `OPEN` (job search); admin → all (Posts tab) |
| `GET /posts/recommended` | provider | `OPEN` posts matching the provider's trades |
| `GET /posts/:postId` | any | Shared post-details screen with `permissions` |
| `PATCH /posts/:postId` | client | Edit while `OPEN` with no accepted application |
| `PATCH /posts/:postId/status` | client, admin | Through `TRANSITIONS.jobPost` |
| `POST /posts/:postId/photos` | client | Add photos (total ≤ 10) |
| `DELETE /posts/:postId/photos/:photoId` | client | Remove a photo |

**Phase 3 adds** to this router: `POST /posts/:postId/applications`, `POST /posts/:postId/invitations`, and the `applications` / `invitations` / `myApplication` / `myInvitation` blocks in `GET /posts/:postId`.

---

## 2. Discovery & Reuse

- `providerRepo.isVerified`, provider trades (Phase 1): `canApply` needs `providerVerified`, and recommendations need the trades.
- `uploadImages`, `saveFile` / `deleteFile` / `deleteFiles` / `publicUrl` (Phase 0). Photos go to the **public** Neon bucket (`STORAGE.FOLDERS.POST_PHOTOS`); `job_post_photos.photo_url` stores the object **key**, and responses expose `url: publicUrl(key)`.
- `uuidParams`, `paginationQuery`, `statusBody(JobPostStatus)`, `positiveMoney`, `sortField`, `requiredText`, `optionalText` (common.js).
- `assertTransition` / `allowedNextStatuses('jobPost', …)`.
- `notifyMany` (`POST_STATUS` and `APPLICATION_STATUS` on cancel/ban).
- The `createProvider` nested-create style from `repositories/auth.js`, for `createPost`.

Cancelling a post must reject pending applications and delete pending invitations. Those tables are owned by Phase 3's modules, so create **`repositories/applications.js` and `repositories/invitations.js` now**, with only the functions this phase needs. Phase 3 extends the same files; never create a second copy.

---

## 3. Schema

No change (Phase 0 converted `JobPostTrade.type` to `trade_types` and indexed `job_posts(status, created_at)`).

---

## 4. Repositories

### `repositories/posts.js`

```js
// Projections
const postInclude = {
  trades: { select: { type: true, count: true } },
  photos: { select: { id: true, photo_url: true } },
  client: { select: { user: { select: { u_id: true, fname: true, lname: true, city: true } } } },
};

// Find / List
export const findById = (post_id, db = prisma) => db.jobPost.findUnique({ where: { post_id }, include: postInclude });
export const list = async (filters) => { /* main plan §6.5 */ };
export const listOpenByTrades = ({ trades, excludePostIds }, db = prisma) => db.jobPost.findMany({
  where: { status: 'OPEN', trades: { some: { type: { in: trades } } }, post_id: { notIn: excludePostIds } },
  include: postInclude, orderBy: { created_at: 'desc' }, take: 100,
});
export const countPhotos = (post_id, db = prisma) => db.jobPostPhoto.count({ where: { post_id } });
export const findPhoto = (id, db = prisma) => db.jobPostPhoto.findUnique({ where: { id } });

// Create / Update
export const create = ({ posted_by, data, trades, photoUrls }, db = prisma) =>
  db.jobPost.create({
    data: { ...data, posted_by, trades: { create: trades }, photos: { create: photoUrls.map((photo_url) => ({ photo_url })) } },
    include: postInclude,
  });
export const update = (post_id, { data, trades }, db = prisma) => { /* update + (if trades) deleteMany/createMany job_post_trades */ };
export const updateStatusGuarded = (post_id, from, to, db = prisma) =>
  db.jobPost.updateMany({ where: { post_id, status: from }, data: { status: to } });
export const addPhotos = (post_id, photoUrls, db = prisma) => db.jobPostPhoto.createMany({ data: photoUrls.map((photo_url) => ({ post_id, photo_url })) });
export const deletePhoto = (id, db = prisma) => db.jobPostPhoto.delete({ where: { id } });
```

`list` supports `postedBy, statuses, trade, city, property_type, minBudget, maxBudget, q, sort (newest | budget_high | budget_low), page, limit`. Keep `sortToOrderBy` a small map in the same file.

### `repositories/applications.js` (created here, extended in Phase 3)

```js
export const findByPostAndProvider = (post_id, provider_id, db = prisma) =>
  db.jobApplication.findUnique({ where: { post_id_provider_id: { post_id, provider_id } } });
export const listPostIdsForProvider = (provider_id, db = prisma) =>
  db.jobApplication.findMany({ where: { provider_id }, select: { post_id: true } });
export const countAcceptedForPost = (post_id, db = prisma) =>
  db.jobApplication.count({ where: { post_id, status: 'ACCEPTED' } });
export const listPendingForPost = (post_id, db = prisma) =>
  db.jobApplication.findMany({ where: { post_id, status: 'PENDING' }, select: { app_id: true, provider_id: true } });
export const rejectPendingForPost = (post_id, db = prisma) =>
  db.jobApplication.updateMany({ where: { post_id, status: 'PENDING' }, data: { status: 'REJECTED' } });
```

### `repositories/invitations.js` (created here, extended in Phase 3)

`findByPostAndProvider`, `listPendingForPost`, and `deletePendingForPost(post_id, db)` → `deleteMany({ where: { post_id, status: 'PENDING' } })`.

---

## 5. Policy: `policies/posts.js`

Implement main plan §6.3 with `ACTORS.*` constants:

| Function | Rule |
|---|---|
| `relationToPost(viewer, post)` | `admin` / `owner` (client + `posted_by`) / `provider` / `none` |
| `canViewPost(viewer, post, { myApplication, myInvitation })` | owner/admin → true; provider → `OPEN` **or** has an application/invitation; other clients → false (404) |
| `postPermissions(viewer, post, ctx)` | `canEdit` (owner, `OPEN`, `!ctx.hasAccepted`), `canInvite` (owner, `OPEN`), `canAddPhotos` (owner, `OPEN`), `canViewApplications` (owner/admin), `canApply` (provider, `OPEN`, no application, verified), `canWithdraw` (provider with a `PENDING` application), `allowedStatuses` = `allowedNextStatuses('jobPost', status, rel)` |
| `postScopeFor(viewer)` | client → `{ postedBy }`; provider → `{ statuses: ['OPEN'] }`; admin → `{}` (may filter `status`) |
| `rankRecommended(posts, provider)` | Pure ranking: +1 per matching trade, +2 same city (`post.location` contains `provider.city`, case-insensitive), then newest. Returns the top `RECOMMENDED_POSTS_LIMIT`. |

Keep ranking in the policy file (it is pure) or a `posts` helper in the service; never in the repository.

---

## 6. Service: `services/posts.js`

Logger: `logger.child({ layer: 'service', module: 'posts' })`.

| Function | Behaviour / errors / logs |
|---|---|
| `createPost(viewer, body, files)` | `files.length > UPLOADS.MAX_POST_PHOTOS` → 400 `'A post can have at most 10 photos'`. Save each photo to Neon (`saveFile(buffer, { folder: STORAGE.FOLDERS.POST_PHOTOS, originalName, mimeType, visibility: 'public' })`). `postRepo.create` with the keys. On DB error, `deleteFiles(keys, 'public')` and rethrow. `info` `{ userId, postId }` `'Job post created'`. Returns `{ post }`. |
| `listPosts(viewer, query)` | `postRepo.list({ ...query, ...postScopeFor(viewer) })` → `{ items, meta }`. |
| `listRecommended(viewer)` | Load the provider (trades + city). No trades → `{ items: [] }`. `excludePostIds` = posts already applied to. `rankRecommended`. `debug` log. |
| `getPost(viewer, postId)` | Main plan §6.4. In this phase provider ctx = `{ myApplication, myInvitation, providerVerified }` and owner ctx = `{ hasAccepted }`. Hidden → 404 `NotFoundError('Post')`. Returns `{ post, permissions }`. |
| `updatePost(viewer, postId, body)` | Load (404). Not owner → 404 (hidden from other clients) — an admin hits the route-level 403 first. Status ≠ `OPEN` → 409 `'Only open posts can be edited'`. `countAcceptedForPost > 0` → 409 `'Posts with an accepted application cannot be edited'`. `info` `'Job post updated'`. |
| `changeStatus(viewer, postId, { status, reason })` | Load + `canViewPost` (404). `actor = relationToPost`. `assertTransition('jobPost', post.status, status, actor)`. In `runInTransaction`: `updateStatusGuarded` (count 0 → 409 `'Post status was changed by someone else, reload and try again'`), then `SIDE_EFFECTS[status]`. `info` `{ actorId, postId, from, to }` `'Post status changed'`. |
| `addPhotos(viewer, postId, files)` | Owner + `OPEN` (409 otherwise). `countPhotos + files.length > 10` → 409 `'A post can have at most 10 photos'`. |
| `deletePhoto(viewer, postId, photoId)` | Owner + `OPEN`; the photo must belong to the post (else 404 `NotFoundError('Photo')`). Delete the row, then `deleteFile(key, 'public')`. |

**`SIDE_EFFECTS` (one place, run inside the transaction):**

| → Status | Effects |
|---|---|
| `CANCELLED` (owner, or admin from `IN_PROGRESS`) | `listPendingForPost` → `rejectPendingForPost` → `notifyMany` each applicant (`APPLICATION_STATUS`, "The post '<title>' was cancelled"). `deletePendingForPost` invitations → notify each invitee (`INVITATION_STATUS`). |
| `BANNED` (admin) | Same as `CANCELLED`, plus notify the owner (`POST_STATUS`, includes `reason`). |
| `OPEN` (admin unban) | Notify the owner (`POST_STATUS`). |
| `COMPLETED` (owner closes) | No extra effects. |

---

## 7. Validation: `validations/postValidator.js`

```js
// Shared local fields
const tradeNeed = z.object({ type: z.enum(Object.values(trade_types)), count: z.coerce.number().int().min(1).max(50) });
const tradesNeedField = z.preprocess(
  (v) => (typeof v === 'string' ? JSON.parse(v) : v),   // multipart sends JSON text
  z.array(tradeNeed).min(1, 'Add at least one trade')
    .refine((l) => new Set(l.map((t) => t.type)).size === l.length, 'Each trade can appear only once'),
);

// Params & queries
export const postIdParams = uuidParams('postId');
export const postPhotoParams = uuidParams('postId', 'photoId');
export const listPostsQuery = paginationQuery.extend({
  q: optionalText('Search text', 100), trade: z.enum(Object.values(trade_types)).optional(),
  city: optionalText('City'), property_type: optionalText('Property type', 50),
  minBudget: z.coerce.number().nonnegative().optional(), maxBudget: z.coerce.number().positive().optional(),
  status: z.enum(Object.values(JobPostStatus)).optional(),   // honoured for admins only
  sort: sortField(['newest', 'budget_high', 'budget_low']),
}).refine((q) => !q.minBudget || !q.maxBudget || q.minBudget <= q.maxBudget, { path: ['maxBudget'], message: 'maxBudget must be greater than minBudget' });

// Create & update
export const createPostSchema = z.object({
  title: requiredText('Title', 150), description: optionalText('Description', 5000),
  property_type: requiredText('Property type', 50), property_space: optionalText('Property space', 50),
  location: requiredText('Location', 200), budget: positiveMoney('Budget').optional(), trades: tradesNeedField,
});
export const updatePostSchema = createPostSchema.partial().refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
export const postStatusSchema = statusBody(JobPostStatus);
```

A malformed `trades` JSON string must produce a 400 `'Trades must be valid JSON'`, not a 500 (wrap `JSON.parse` in a try and return the raw value so Zod reports the error).

---

## 8. Controllers: `controllers/posts.js`

`createPost` (201), `listPosts`, `listRecommended`, `getPost`, `updatePost`, `changeStatus`, `addPhotos` (201), `deletePhoto` (204). Thin; `req.files` passed to the service.

---

## 9. Routes: `routes/posts.js` (mount `app.use('/api/v1/posts', postRouter)`)

`router.use(verifyAuth)`. `/recommended` comes **before** `/:postId`.

| Order | Route | Chain | `@access` |
|---|---|---|---|
| 1 | `GET /` | `validate({ query: listPostsQuery })` | Private (Authenticated) |
| 2 | `GET /recommended` | `allowedTo(ROLES.PROVIDER)` | Private (Provider) |
| 3 | `POST /` | `allowedTo(ROLES.CLIENT), uploadImages('photos', UPLOADS.MAX_POST_PHOTOS), validate({ body: createPostSchema })` | Private (Client) |
| 4 | `GET /:postId` | `validate({ params: postIdParams })` | Private (Authenticated) |
| 5 | `PATCH /:postId` | `allowedTo(ROLES.CLIENT), validate({ params, body: updatePostSchema })` | Private (Client) |
| 6 | `PATCH /:postId/status` | `allowedTo(ROLES.CLIENT, ROLES.ADMIN), validate({ params, body: postStatusSchema })` | Private (Client, Admin) |
| 7 | `POST /:postId/photos` | `allowedTo(ROLES.CLIENT), validate({ params }), uploadImages('photos', UPLOADS.MAX_POST_PHOTOS)` | Private (Client) |
| 8 | `DELETE /:postId/photos/:photoId` | `allowedTo(ROLES.CLIENT), validate({ params: postPhotoParams })` | Private (Client) |

---

## 10. Tests

### Unit

| File | Must cover |
|---|---|
| `postValidator.test.js` | `trades` as a JSON string and as an array; duplicate trade types; bad JSON → 400 message; `minBudget > maxBudget`; title length 150. |
| `postsPolicy.test.js` | `canViewPost` for owner / other client / provider (OPEN vs CANCELLED with or without an application) / admin. Every `permissions` flag in each status. `postScopeFor` per role. `rankRecommended` ordering (city bonus, trade count, recency tie-break, limit). |
| `postsService.test.js` | Edit blocked when not OPEN (409) or with an accepted application (409). Cancel rejects pending applications, deletes invitations and notifies all, inside one `runInTransaction` call. Guarded update count 0 → 409. Admin BANNED notifies the owner with the reason. Photo limit across existing + new. Uploaded objects deleted (`deleteFiles`) when `create` throws; `storage.js` mocked, never a real bucket. Scope wins over a `postedBy` query param. |
| `postsRoutes.test.js` | 401 without a cookie; provider on `POST /posts` → 403; `/recommended` isn't treated as an id; invalid UUID → 400; multipart create reaches the service. |
| `swagger.test.js` | Add the 8 paths. |

### Integration: `posts.integration.test.js`

1. Client creates a post with 2 photos + 2 trades (multipart) → rows in `job_posts`, `job_post_trades`, `job_post_photos`; two objects exist in the fake storage under `shatably-public/post-photos/` (Phase 0 `fakeStorage` helper), and each photo in the response has a `url` built from the public bucket.
2. A verified provider sees it in `GET /posts` and `/recommended`; an unverified provider sees it in `GET /posts` with `permissions.canApply = false`.
3. Another client → `GET /posts/:id` 404.
4. Owner cancels → status CANCELLED; the provider can no longer see it (404).
5. Admin bans an OPEN post → the owner gets a `POST_STATUS` notification; admin re-opens it.
6. Adding photos beyond 10 → 409.

---

## 11. Swagger: `docs/yaml/posts.yaml`

Tag **Posts**. Schemas:

- `Post`, `PostTradeNeed`, `PostPhoto`
- `PostPermissions` (`canEdit, canInvite, canAddPhotos, canViewApplications, canApply, canWithdraw, allowedStatuses[]`)
- `PostDetailsResponse`, `CreatePostRequest` (multipart: `photos[]` binary, `trades` as a JSON string, with an example), `UpdatePostRequest`, `PostStatusRequest`

Paginated list response with `PageMeta`. Document that `status` filtering is admin-only.

---

## 12. Definition of Done

- [ ] One `/posts` router for all roles; no per-role routes.
- [ ] Cancelling or banning a post rejects pending applications and deletes pending invitations atomically, with notifications.
- [ ] `repositories/applications.js` and `invitations.js` exist once and only contain what Phase 2 needs.
- [ ] Unit, integration and Swagger tests green; `posts.yaml` matches `postValidator.js`.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
