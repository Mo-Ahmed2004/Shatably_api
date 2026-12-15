# Phase 3 — Hiring: Applications & Invitations (Implemented)

> **Source plan:** [docs/implementations/phases/phase-3-hiring.md](../implementations/phases/phase-3-hiring.md)  
> **Public endpoints added:** 9 new endpoints: `/api/v1/applications/*` (4), `/api/v1/invitations/*` (3), and 2 nested create routes under `/api/v1/posts/:postId/*`. There is one router per resource and no per-role routes.

## Status & Verification Snapshot

- **Unit & Swagger tests:** `npm run test:unit`: **346/346 passed**. That is 261 existing tests plus 85 new or updated ones across the validators, policies, services, routes and milestone utils, the provider `forPost` changes, and the Swagger path assertions.
- **Swagger static build:** `npm run docs:build` passed with 35 documented paths. All 89 `$ref`s in the merged spec resolve.
- **Prisma query shapes:** every new or changed repository query passes Prisma client validation, and so do the direct Prisma queries in the integration test. They were checked against an unreachable DB: each call failed only on the connection, never with `PrismaClientValidationError`.
- **Rules sweep (§10.2):** no `prisma` import outside `src/repositories/`, no `console.*`, no `try/catch` in the controllers, every route has `@desc`/`@access`/`@route` (applications 4/4, invitations 3/3, posts 10/10), and there are no role or status string literals in the new services or policies.
- **Pending environment-dependent check:** `npm run test:integration` was not run because no `.env.test` is configured locally. [tests/integration/hiring.integration.test.js](../../tests/integration/hiring.integration.test.js) is ready for PostgreSQL integration runs and CI.
- **Schema:** no change.

---

## Added & Modified Files

### 1. Repositories (`src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/repositories/applications.js](../../src/repositories/applications.js) | Extended | `applicationInclude` (post summary, `provider` via `providerSummarySelect`, milestones ordered by `due_date`, contract `{ c_id, status }`). `findByPostAndProvider` now includes it. New: `findWithPost`, `list` (`providerId`, `postedBy`, `status`, `postId`; `findMany`/`count` transaction), `listForPost`, `listProviderIdsForPost`, `create` (nested milestones), `updateWithMilestones` (scalar update plus milestone replacement in one transaction), and `updateStatusGuarded` (`updateMany`, returns the count). |
| [src/repositories/invitations.js](../../src/repositories/invitations.js) | Extended | `invitationInclude` (post summary with the client's name, provider summary). `findByPostAndProvider` now includes it. New: `findById`, `list`, `listForPost`, `listProviderIdsForPost`, `create`, `markAcceptedIfPending`, `updateStatusGuarded`, and `deleteIfPending`. The last three return counts. |
| [src/repositories/contracts.js](../../src/repositories/contracts.js) | Added | `create({ app_id })`. Phase 4 extends this file. |
| [src/repositories/providers.js](../../src/repositories/providers.js) | Modified | Exports `providerSummarySelect`, which the application and invitation includes reuse. |

### 2. Policies (`src/policies/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/applications.js](../../src/policies/applications.js) | Added | `relationToApplication` (`ADMIN` / `OWNER` / `APPLICANT` / `NONE`), `canViewApplication`, and `applicationPermissions`. `canAccept` and `canDecline` require the transition to be allowed and the post to be `OPEN` or `IN_PROGRESS`. `canWithdraw` and `canEdit` require the applicant on a `PENDING` application. Also exports `applicationScopeFor`: provider → own, client → own posts, admin → all. |
| [src/policies/invitations.js](../../src/policies/invitations.js) | Added | `relationToInvitation` (`ADMIN` / `OWNER` / `INVITEE` / `NONE`), `canViewInvitation`, and `invitationPermissions`. `canDecline` requires the invitee and `PENDING`. `canCancel` requires the owner and `PENDING`. `canApply` requires the invitee, `PENDING`, and an `OPEN` post. Also exports `invitationScopeFor`. |
| [src/policies/providers.js](../../src/policies/providers.js) | Modified | `providerPermissions(viewer, provider, ctx)` adds `canInvite`. It is true only when the viewer owns the post in `forPost`, the post is `OPEN`, the provider is visible, and the provider has not already been invited or applied. |

### 3. Validations (`src/validations/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/validations/applicationValidator.js](../../src/validations/applicationValidator.js) | Added | `applicationIdParams`, `listApplicationsQuery`, `createApplicationSchema`, `updateApplicationSchema` (`.partial()` plus a non-empty refine), and `applicationStatusSchema`. Applications take 1–20 milestones. Refines check that the milestones sum to the bid, that due dates are on or after `start_date`, and that `start_date` is not in the past. |
| [src/validations/invitationValidator.js](../../src/validations/invitationValidator.js) | Added | `invitationIdParams`, `listInvitationsQuery`, `createInvitationSchema` (`provider_id` UUID, optional `message` ≤ 1000), and `invitationStatusSchema`. |
| [src/validations/providerValidator.js](../../src/validations/providerValidator.js) | Modified | Adds the optional `forPost` UUID to the provider search query. |

### 4. Services & Shared Helpers

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/applications.js](../../src/services/applications.js) | Added | `formatApplication`, `presentApplication`, `listApplications` (the scope wins and items carry permissions), and `getApplication` (`{ application, permissions }`). `apply` checks, in order: post visible, post `OPEN`, provider verified, not already applied. It then creates the application and auto-accepts a pending invitation in one transaction, with notifications. `updateApplication` lets only the applicant edit and only while `PENDING`, and re-checks the milestone sum and dates against stored values. `changeStatus` runs the transitions table, a guarded update and `SIDE_EFFECTS` in one transaction. |
| [src/services/invitations.js](../../src/services/invitations.js) | Added | `formatInvitation`, `presentInvitation`, and `listInvitations`. `invite` requires the owner, an `OPEN` post and a verified provider, and rejects a provider who has already applied or been invited. It creates the invitation and sends `NEW_INVITATION` in one transaction. `cancel` lets the owner delete a pending invitation, with no notification. `decline` lets the invitee decline: a guarded update, then `INVITATION_STATUS` to the owner with the reason. |
| [src/services/posts.js](../../src/services/posts.js) | Modified | `getPost` returns `applications[]` and `invitations[]` with permissions to the owner and admins, and `myApplication` / `myInvitation` to providers. |
| [src/services/providers.js](../../src/services/providers.js) | Modified | `searchProviders` accepts `forPost`. For the post's owner, each card gets `alreadyInvited`, `alreadyApplied` and `permissions.canInvite`. |
| [src/services/accounts.js](../../src/services/accounts.js) | Modified | Adds `formatProviderSummary` and `providerDisplayName`, shared by the application and invitation services. |
| [src/utils/milestones.js](../../src/utils/milestones.js) | Added | `milestonesSumToBid` (0.005 tolerance) and `milestonesDueAfterStart`. The validator and the service both use them. |

**Application status side effects (inside the status transaction):**

| → Status | Effects |
|---|---|
| `ACCEPTED` | Creates the contract. If the post is `OPEN`, moves it to `IN_PROGRESS`. Sends `APPLICATION_STATUS` to the provider with a link to the contract. |
| `REJECTED` | Sends `APPLICATION_STATUS` to the provider, including the reason. |
| `WITHDRAWN` | Notifies the post owner. |

### 5. Controllers, Routes & App Mounting

| File | Action | Purpose |
|---|---|---|
| [src/controllers/applications.js](../../src/controllers/applications.js) | Added | Thin handlers: `apply` (201), `listApplications`, `getApplication`, `updateApplication`, `changeStatus`. |
| [src/controllers/invitations.js](../../src/controllers/invitations.js) | Added | Thin handlers: `invite` (201), `listInvitations`, `decline`, `cancel` (204). |
| [src/routes/applications.js](../../src/routes/applications.js) | Added | Mounted at `/api/v1/applications`: `GET /`, `GET /:appId`, `PATCH /:appId`, `PATCH /:appId/status`. |
| [src/routes/invitations.js](../../src/routes/invitations.js) | Added | Mounted at `/api/v1/invitations`: `GET /`, `PATCH /:invId/status`, `DELETE /:invId`. |
| [src/routes/posts.js](../../src/routes/posts.js) | Modified | Adds `POST /:postId/applications` (provider) and `POST /:postId/invitations` (client). |
| [src/app.js](../../src/app.js) | Modified | Mounts the invitations and applications routers. |

### 6. OpenAPI / Swagger (`docs/yaml/`)

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/applications.yaml](../../docs/yaml/applications.yaml) | Added | Tag **Applications**, 5 operations, and `AppIdPath`. Shared schemas: `ProviderSummary`, `JobPostSummary`, `ApplicationStatus`, `MilestoneStatus`, `MilestoneInput`, `Milestone`, `ApplicationPermissions`, `Application`, `ApplicationWithPermissions`, plus the request and response schemas. |
| [docs/yaml/invitations.yaml](../../docs/yaml/invitations.yaml) | Added | Tag **Invitations**, 4 operations, `InvIdPath`, and schemas `InvitationStatus`, `InvitationPermissions`, `Invitation`, `InvitationWithPermissions`, plus the request and response schemas. |
| [docs/yaml/posts.yaml](../../docs/yaml/posts.yaml) | Modified | `PostDetails` gains `applications`, `invitations`, `myApplication` and `myInvitation`. |
| [docs/yaml/providers.yaml](../../docs/yaml/providers.yaml) | Modified | Adds the `forPost` query parameter. `ProviderCard` gains `alreadyInvited`, `alreadyApplied` and `permissions`. `ProviderPermissions` gains `canInvite`. |

### 7. Tests (`tests/`)

| File | Scope | What it verifies |
|---|---|---|
| [tests/unit/applicationValidator.test.js](../../tests/unit/applicationValidator.test.js) | Unit | Milestone count bounds, sum vs bid (with tolerance), due dates before the start date, past start date, partial update and the empty-update refine, UUID params, status enum. |
| [tests/unit/invitationValidator.test.js](../../tests/unit/invitationValidator.test.js) | Unit | `provider_id` UUID message, message length, status enum, list query. |
| [tests/unit/applicationsPolicy.test.js](../../tests/unit/applicationsPolicy.test.js) | Unit | Relations, visibility, every permission flag per status, post status and role, and scopes. |
| [tests/unit/invitationsPolicy.test.js](../../tests/unit/invitationsPolicy.test.js) | Unit | Relations, visibility, `canDecline` / `canCancel` / `canApply` (including a non-`OPEN` post), and scopes. |
| [tests/unit/applicationsService.test.js](../../tests/unit/applicationsService.test.js) | Unit | Apply ordering (404 / 409 / 403 / 409), invitation auto-accept and its notifications, edit rules and stored-value milestone checks, accept side effects (contract, post `IN_PROGRESS`, notification), reject with reason, withdraw, a guarded update returning 0 → 409, and 403 / 404 on status changes. |
| [tests/unit/invitationsService.test.js](../../tests/unit/invitationsService.test.js) | Unit | Invite guards (not owner, closed post, unverified provider, already applied or invited), notification in the transaction, cancel 404 / 409 with no notification, decline with reason, a guarded update returning 0 → 409. |
| [tests/unit/applicationsRoutes.test.js](../../tests/unit/applicationsRoutes.test.js) | Unit | 401 without a cookie, role guards on the nested apply route, UUID and body validation, status route wiring. |
| [tests/unit/invitationsRoutes.test.js](../../tests/unit/invitationsRoutes.test.js) | Unit | 401, the client-only invite route, 204 on cancel, decline validation. |
| [tests/unit/postsService.test.js](../../tests/unit/postsService.test.js) | Modified | Tests for the owner payload (`applications` / `invitations`) and the provider payload (`myApplication` / `myInvitation`). |
| [tests/unit/providersService.test.js](../../tests/unit/providersService.test.js) | Modified | `searchProviders` with `forPost`: owner flags, non-owner ignored, `canInvite`. |
| [tests/unit/providersPolicy.test.js](../../tests/unit/providersPolicy.test.js), [tests/unit/providerValidator.test.js](../../tests/unit/providerValidator.test.js), [tests/unit/utils.test.js](../../tests/unit/utils.test.js) | Modified | `canInvite`, the `forPost` param and the milestone helpers. |
| [tests/unit/swagger.test.js](../../tests/unit/swagger.test.js) | Modified | Asserts the 9 new operations. |
| [tests/integration/hiring.integration.test.js](../../tests/integration/hiring.integration.test.js) | Integration | Apply with milestones; the unverified provider is 403; invite then apply auto-accepts the invitation; decline and cancel flows; accept creates the contract and moves the post to `IN_PROGRESS`; reject and withdraw notifications; `forPost` provider search flags. Cleanup deletes contracts before users because `Contract.app_id` is `Restrict`. |

---

## Notes & Deviations from the Plan

- **`canApply` on an invitation** also requires the post to be `OPEN`, so the UI never offers an action the service would reject with a 409.
- **`start_date` not in the past** is also enforced on application update, not only on create.
- **`findByPostAndProvider`** in both repositories now returns related data, so `getPost` can present `myApplication` / `myInvitation` without a second query.
- **List endpoints** return `permissions` on every item, the same shape as the single-item endpoints.
- **Cancelling an invitation** sends no notification, as the plan specifies.
- **`excludeIds` on `providerRepo.search`** was not added, because the plan marks it as not needed now.
