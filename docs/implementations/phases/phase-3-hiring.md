# Phase 3 — Hiring (Invitations & Applications)

| | |
|---|---|
| **Depends on** | [Phase 2](phase-2-posts.md) |
| **Unlocks** | Phase 4 (contracts are created when an application is accepted) |
| **Main plan** | [§7.4 Invitations](../features_implementation_plan.md#74-invitations-invitations--creation-nested-under-posts) · [§7.5 Applications](../features_implementation_plan.md#75-applications-applications--creation-nested-under-posts) · [§8.1 Post details](../features_implementation_plan.md#81-post-details) · [§9 Lifecycles](../features_implementation_plan.md#9-status-lifecycles) · [§15 Business rules](../features_implementation_plan.md#15-business-rules) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) |

---

## 1. Scope

### Invitations

| Method & Path | Who | Summary |
|---|---|---|
| `POST /posts/:postId/invitations` | client | Invite a verified provider to an own `OPEN` post |
| `GET /invitations` | client, provider, admin | Scoped: provider → received; client → sent; admin → all |
| `PATCH /invitations/:invId/status` | provider | `DECLINED` only |
| `DELETE /invitations/:invId` | client | Cancel own `PENDING` invitation |

### Applications

| Method & Path | Who | Summary |
|---|---|---|
| `POST /posts/:postId/applications` | provider | Apply with bid + milestones (also accepts a pending invitation) |
| `GET /applications` | any | Scoped: provider → own; client → on own posts; admin → all |
| `GET /applications/:appId` | any | Applicant, post owner, admin (else 404) |
| `PATCH /applications/:appId` | provider | Edit bid / message / dates / milestones while `PENDING` |
| `PATCH /applications/:appId/status` | client, provider, admin | `ACCEPTED` / `REJECTED` (owner, admin), `WITHDRAWN` (applicant) |

### Extensions to earlier phases

| Endpoint | Extension |
|---|---|
| `GET /posts/:postId` | Owner/admin receive `applications[]` (provider summary + milestones + per-item `permissions { canAccept, canDecline }`) and `invitations[]`. Providers receive `myApplication` and `myInvitation`. |
| `GET /providers` | Optional `forPost=<postId>`: each item gets `alreadyInvited` and `alreadyApplied`, plus `permissions.canInvite` for the owning client (the "+" buttons in the invite screen). |

### Business rules applied here (main plan §15)

- **Accepting an invitation = applying.** No "accept invitation" endpoint. Applying sets a matching `PENDING` invitation to `ACCEPTED` in the same transaction; there is no link table (removed in Phase 0).
- **Multiple hires per post.** Accepting one application does **not** reject the others. The first acceptance moves the post `OPEN → IN_PROGRESS`; further `PENDING` applications can still be accepted while the post is `IN_PROGRESS`. New applications and invitations need the post to be `OPEN`.
- **Unverified providers** (`doc_status ≠ APPROVED`) cannot apply and cannot be invited.

---

## 2. Discovery & Reuse

- Extend **the same** `repositories/applications.js` and `repositories/invitations.js` created in Phase 2. Don't create new files.
- `postRepo.findById`, `relationToPost`, `canViewPost` (Phase 2) for every post check.
- `providerRepo.isVerified`, `providerRepo.search` (Phase 1); `forPost` is an extension of the existing search, not a new endpoint.
- `assertTransition` with `application` / `invitation`; `runInTransaction`; `notify`.
- Create a **minimal `repositories/contracts.js`** with `create` only. Phase 4 extends it.

---

## 3. Schema

No change. Rely on `@@unique([post_id, provider_id])` on both `job_applications` and `job_invitations` (P2002 → 409 handled globally).

---

## 4. Repositories

### `repositories/invitations.js` (extend)

| Function | Notes |
|---|---|
| `create({ post_id, provider_id, message }, db)` | |
| `findById(inv_id, db)` | include `jobPost: { select: { post_id, title, posted_by, status } }` |
| `list({ providerId, postedBy, status, postId, page, limit })` | Includes post title and provider/client summary; `created_at` doesn't exist, so order by `jobPost.created_at desc`. |
| `listForPost(post_id, db)` | Includes a provider summary. |
| `markAcceptedIfPending(post_id, provider_id, db)` | `updateMany({ where: { post_id, provider_id, status: 'PENDING' }, data: { status: 'ACCEPTED' } })` |
| `updateStatusGuarded(inv_id, from, to, db)` | `updateMany` with a status guard |
| `deleteIfPending(inv_id, db)` | `deleteMany({ where: { inv_id, status: 'PENDING' } })` |
| `listProviderIdsForPost(post_id)` | For `forPost` flags |

### `repositories/applications.js` (extend)

| Function | Notes |
|---|---|
| `create({ post_id, provider_id, bid, message, start_date, duration, milestones }, db)` | Nested `milestones: { create: [...] }` in one call |
| `findWithPost(app_id, db)` | include `jobPost` (id, title, status, posted_by), `milestones`, `provider` summary |
| `list({ providerId, postedBy, status, postId, page, limit })` | |
| `listForPost(post_id, db)` | Provider summary (name, city, avg_rating, provider_type) + milestones |
| `updateWithMilestones(app_id, { data, milestones }, db)` | `update` + (if milestones) `milestone.deleteMany({ app_id })` + `createMany` |
| `updateStatusGuarded(app_id, from, to, db)` | `updateMany({ where: { app_id, status: from } })` → count |
| `listProviderIdsForPost(post_id)` | For `forPost` flags |

### `repositories/contracts.js` (new, minimal)

`create({ app_id }, db)` → `db.contract.create({ data: { app_id } })`.

### `repositories/providers.js` (extend)

`search(...)` accepts optional `excludeIds` (not needed now) and returns `u_id` so the service can attach `forPost` flags. **No query duplication.**

---

## 5. Policies

### `policies/invitations.js`

| Function | Rule |
|---|---|
| `relationToInvitation(viewer, inv)` | `admin`; `owner` (client who owns `inv.jobPost`); `invitee` (provider = `inv.provider_id`); `none` |
| `canViewInvitation` | `rel !== 'none'` |
| `invitationPermissions` | `{ canDecline: invitee && PENDING, canCancel: owner && PENDING, canApply: invitee && PENDING }` |
| `invitationScopeFor(viewer)` | provider → `{ providerId }`; client → `{ postedBy }`; admin → `{}` |

### `policies/applications.js`

| Function | Rule |
|---|---|
| `relationToApplication(viewer, app)` | `admin` / `owner` (post owner) / `applicant` / `none` |
| `canViewApplication` | `rel !== 'none'` |
| `applicationPermissions(viewer, app)` | `canAccept` / `canDecline`: allowed by `TRANSITIONS.application` **and** post status ∈ `OPEN, IN_PROGRESS`. `canWithdraw` / `canEdit`: applicant && `PENDING`. |
| `applicationScopeFor(viewer)` | provider → `{ providerId }`; client → `{ postedBy }`; admin → `{}` |

### `policies/providers.js` (extend)

`providerPermissions(viewer, provider, ctx)` adds `canInvite: ctx.forPostOwned && post OPEN && provider visible && !ctx.alreadyInvited && !ctx.alreadyApplied`.

### `policies/posts.js` (extend)

`postPermissions` unchanged; `canApply` now really uses `myApplication`.

---

## 6. Services

### `services/invitations.js` (logger `module: 'invitations'`)

| Function | Behaviour |
|---|---|
| `invite(viewer, postId, { provider_id, message })` | Post: load + must be owner (else 404); status ≠ `OPEN` → 409 `'Invitations can only be sent for open posts'`. `isVerified(provider_id)` false → 404 `NotFoundError('Provider')` (hidden). Already applied → 409 `'This provider has already applied to this post'`. In a transaction: `create` (duplicate → P2002 → 409, or pre-check for the message `'This provider has already been invited to this post'`) + `notify(NEW_INVITATION, attachTo: { model: 'jobInvitation', id })`. Log `info`. |
| `listInvitations(viewer, query)` | Scope wins → `{ items, meta }`, each item with `permissions`. |
| `decline(viewer, invId, { status, reason })` | Load + view check (404). `assertTransition('invitation', from, 'DECLINED', rel)`. Guarded update (count 0 → 409). Notify the client (`INVITATION_STATUS`). Status values other than `DECLINED` fail with the descriptive 409/403 from `assertTransition`. |
| `cancel(viewer, invId)` | Owner only (else 404). `deleteIfPending` count 0 → 409 `'Only pending invitations can be cancelled'`. Log `info`. |

### `services/applications.js` (logger `module: 'applications'`)

| Function | Behaviour |
|---|---|
| `apply(viewer, postId, body)` | Post: load + `canViewPost` (404); status ≠ `OPEN` → 409 `'This post is no longer accepting applications'`. `isVerified(viewer.u_id)` false → 403 `'Your account must be verified before you can apply'`. Existing application → 409 `'You have already applied to this post'`. In `runInTransaction`: `applicationRepo.create` (with milestones) → `invitationRepo.markAcceptedIfPending` → if count = 1, notify the client (`INVITATION_STATUS`, "accepted by applying") → `notify(NEW_APPLICATION to the owner, attachTo jobApplication)`. Log `info` `{ providerId, postId, appId, viaInvitation }`. |
| `listApplications(viewer, query)` | Scope wins. |
| `getApplication(viewer, appId)` | 404 if hidden. Returns `{ application, permissions }`. |
| `updateApplication(viewer, appId, body)` | Applicant only (404 otherwise); status ≠ `PENDING` → 409 `'Only pending applications can be edited'`. If `bid` or `milestones` change, re-check that the sum of milestone amounts = bid (the validator checks the body; the service re-checks against stored values when only one of them is sent): 400 `'Milestone amounts must add up to the bid'`. |
| `changeStatus(viewer, appId, { status, reason })` | Main plan §9.2 exactly: load (404) → `actor` → `assertTransition('application', …)`. For `ACCEPTED`/`REJECTED`: post status ∉ `OPEN, IN_PROGRESS` → 409 `'Applications can only be accepted or declined on open or in-progress posts'`. Then in `runInTransaction`: `updateStatusGuarded` (count 0 → 409 `'Application status was changed by someone else, reload and try again'`) + `SIDE_EFFECTS[status]`. |

**`SIDE_EFFECTS`**

| → Status | Effects (same `tx`) |
|---|---|
| `ACCEPTED` | `contractRepo.create({ app_id })`. If the post is `OPEN` → `postRepo.updateStatusGuarded(post, 'OPEN', 'IN_PROGRESS')`. Notify the provider (`APPLICATION_STATUS`, link `/contracts/<c_id>`). Other applications untouched. |
| `REJECTED` | Notify the provider (`APPLICATION_STATUS`, with `reason`). |
| `WITHDRAWN` | Notify the post owner (`APPLICATION_STATUS`). |

### `services/posts.js` (extend `getPost`)

Owner/admin: `applications = applicationRepo.listForPost(postId)` mapped with `applicationPermissions`, plus `invitations = invitationRepo.listForPost(postId)`. Provider: `myApplication`, `myInvitation`. Main plan §8.1 is the response contract.

### `services/providers.js` (extend `searchProviders`)

If `query.forPost`: load the post. If the viewer isn't the owning client, ignore `forPost` (no flags, no error), so search behaves the same for everyone else. Otherwise, fetch `listProviderIdsForPost` from both repositories once and set `alreadyInvited`, `alreadyApplied` and `permissions.canInvite` per item.

---

## 7. Validation

### `validations/invitationValidator.js`

```js
export const invitationIdParams = uuidParams('invId');
export const createInvitationSchema = z.object({ provider_id: z.uuid('provider_id must be a valid id'), message: optionalText('Message', 1000) });
export const listInvitationsQuery = paginationQuery.extend({ status: z.enum(Object.values(InvitationStatus)).optional(), postId: z.uuid().optional() });
export const invitationStatusSchema = statusBody(InvitationStatus);
```

### `validations/applicationValidator.js`

```js
const milestoneInput = z.object({
  title: requiredText('Milestone title', 150), description: optionalText('Milestone description', 2000),
  amount: positiveMoney('Milestone amount'), due_date: dateField('Due date'),
});
const applicationBody = z.object({
  bid: positiveMoney('Bid'), message: optionalText('Message', 2000),
  start_date: dateField('Start date'), duration: requiredText('Duration', 50),
  milestones: z.array(milestoneInput).min(1, 'Add at least one milestone').max(20, 'At most 20 milestones'),
});
const sumsToBid = (b) => !b.milestones || b.bid === undefined
  || Math.abs(b.milestones.reduce((s, m) => s + m.amount, 0) - b.bid) < 0.005;
const datesAfterStart = (b) => !b.milestones || !b.start_date || b.milestones.every((m) => m.due_date >= b.start_date);

export const applicationIdParams = uuidParams('appId');
export const createApplicationSchema = applicationBody
  .refine(sumsToBid, { path: ['milestones'], message: 'Milestone amounts must add up to the bid' })
  .refine(datesAfterStart, { path: ['milestones'], message: 'Milestone due dates must be on or after the start date' })
  .refine((b) => b.start_date >= startOfToday(), { path: ['start_date'], message: 'Start date cannot be in the past' });
export const updateApplicationSchema = applicationBody.partial()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update')
  .refine(sumsToBid, { path: ['milestones'], message: 'Milestone amounts must add up to the bid' })
  .refine(datesAfterStart, { path: ['milestones'], message: 'Milestone due dates must be on or after the start date' });
export const listApplicationsQuery = paginationQuery.extend({ status: z.enum(Object.values(ApplicationStatus)).optional(), postId: z.uuid().optional() });
export const applicationStatusSchema = statusBody(ApplicationStatus);
```

`startOfToday` lives in `utils/` if a second module needs it (Phase 4 doesn't), otherwise local.

### `validations/providerValidator.js` (extend)

`searchProvidersQuery` gets `forPost: z.uuid('forPost must be a valid id').optional()`.

---

## 8. Controllers

- `controllers/invitations.js`: `invite` (201), `listInvitations`, `decline`, `cancel` (204).
- `controllers/applications.js`: `apply` (201), `listApplications`, `getApplication`, `updateApplication`, `changeStatus`.

---

## 9. Routes

### `routes/posts.js` (extend; nested creation, main plan §6.1)

| Route | Chain | `@access` |
|---|---|---|
| `POST /:postId/applications` | `allowedTo(ROLES.PROVIDER), validate({ params: postIdParams, body: createApplicationSchema })` → `applications.apply` | Private (Provider) |
| `POST /:postId/invitations` | `allowedTo(ROLES.CLIENT), validate({ params: postIdParams, body: createInvitationSchema })` → `invitations.invite` | Private (Client) |

### `routes/invitations.js` (mount `/api/v1/invitations`, `router.use(verifyAuth)`)

| Route | Chain | `@access` |
|---|---|---|
| `GET /` | `validate({ query: listInvitationsQuery })` | Private (Authenticated) |
| `PATCH /:invId/status` | `allowedTo(ROLES.PROVIDER), validate({ params, body: invitationStatusSchema })` | Private (Provider) |
| `DELETE /:invId` | `allowedTo(ROLES.CLIENT), validate({ params })` | Private (Client) |

### `routes/applications.js` (mount `/api/v1/applications`, `router.use(verifyAuth)`)

| Route | Chain | `@access` |
|---|---|---|
| `GET /` | `validate({ query: listApplicationsQuery })` | Private (Authenticated) |
| `GET /:appId` | `validate({ params })` | Private (Authenticated) |
| `PATCH /:appId` | `allowedTo(ROLES.PROVIDER), validate({ params, body: updateApplicationSchema })` | Private (Provider) |
| `PATCH /:appId/status` | `allowedTo(ROLES.CLIENT, ROLES.PROVIDER, ROLES.ADMIN), validate({ params, body: applicationStatusSchema })` | Private (Authenticated) |

---

## 10. Tests

### Unit

| File | Must cover |
|---|---|
| `applicationValidator.test.js` | Sum ≠ bid → message; due date before start; start in the past; 0 milestones; 21 milestones; partial update with only `milestones` still checks dates. |
| `invitationValidator.test.js` | UUID, message length, status enum. |
| `applicationsPolicy.test.js` | Relation matrix. `canAccept` false on a CANCELLED post and on non-PENDING applications. Scopes. |
| `invitationsPolicy.test.js` | Owner/invitee/admin/none; `canDecline` / `canCancel` only while PENDING. |
| `applicationsService.test.js` | Unverified apply → 403. Post not OPEN → 409. Duplicate → 409. Apply with a pending invitation marks it ACCEPTED in the **same** tx and notifies. Accept creates a contract, moves an OPEN post to IN_PROGRESS, doesn't touch other applications. Accept on an IN_PROGRESS post works and leaves its status alone. Owner withdraw → 403. Applicant reject → 403. Guarded count 0 → 409. |
| `invitationsService.test.js` | Invite unverified → 404; invite on a non-OPEN post → 409; invite after the provider applied → 409; decline twice → 409 `Already DECLINED`; cancel non-pending → 409. |
| `postsService.test.js` | `getPost` owner payload includes `applications` with per-item permissions; provider payload includes `myApplication`. |
| `providersService.test.js` | `forPost` flags only for the owning client; other viewers get no flags. |
| `*Routes.test.js` | 401 / 403 / 400 wiring for all 9 endpoints. |
| `swagger.test.js` | Add the 9 new paths. |

### Integration: `hiring.integration.test.js`

1. Client posts; verified provider A applies directly; client invites verified provider B; B applies → B's invitation is `ACCEPTED`.
2. An unverified provider C gets 403 on apply and 404 on being invited.
3. Client accepts A → `contracts` row exists; post `IN_PROGRESS`; B still `PENDING`; client accepts B too → second contract.
4. A tries to accept own application → 403. A third provider sees neither application (404).
5. `GET /providers?forPost=` as the owner shows `alreadyApplied` / `alreadyInvited`.
6. Notifications: the owner has `NEW_APPLICATION` ×2; A has `APPLICATION_STATUS`.

---

## 11. Swagger

- `docs/yaml/invitations.yaml`: `Invitation`, `InvitationPermissions`, `CreateInvitationRequest`, list + status + delete. Includes the nested `POST /api/v1/posts/{postId}/invitations`.
- `docs/yaml/applications.yaml`: `Application`, `MilestoneInput`, `Milestone`, `ApplicationPermissions`, `CreateApplicationRequest` (example where the milestones add up to the bid), `UpdateApplicationRequest`. Includes the nested `POST /api/v1/posts/{postId}/applications`.
- Update `posts.yaml` (`PostDetailsResponse` gains `applications`, `invitations`, `myApplication`, `myInvitation`) and `providers.yaml` (`forPost` param + flags).

---

## 12. Definition of Done

- [ ] No "accept invitation" endpoint; applying accepts the invitation atomically.
- [ ] Accepting one application never rejects the others; contracts are created in the same transaction as the acceptance.
- [ ] Unverified providers can neither apply nor be invited.
- [ ] Unit, integration and Swagger tests green; YAML matches the validators.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
