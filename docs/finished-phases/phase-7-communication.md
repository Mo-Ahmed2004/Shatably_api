# Phase 7 — Communication: Notifications & Chats (Implemented)

> **Source plan:** [docs/implementations/phases/phase-7-communication.md](../implementations/phases/phase-7-communication.md)  
> **Public endpoints added:** 8 new endpoints — 3 under `/api/v1/notifications/*` (without `read-all`, per scope update) and 5 under `/api/v1/chats/*`, plus `permissions.canChat` extended in `policies/providers.js` and `policies/contracts.js` through `canStartChat`.

## Status & Verification Snapshot

- **Phase 7, provider/contract policy, and Swagger unit tests:** **73/73 passed** covering `notificationValidator`, `chatValidator`, `chatsPolicy`, `notificationsService`, `chatsService`, `notificationsRoutes`, `chatsRoutes`, `providersPolicy`, `providersService`, `contractsPolicy`, and `swagger.test.js`.
- **Full unit suite:** `npm run test:unit` — **456/457 passed** (the 1 unrelated failure is the pre-existing midnight timezone check in `tests/unit/applicationValidator.test.js:66`).
- **Swagger static build:** `npm run docs:build` passed with **48 documented paths**. All **448 `$ref` pointers** in the merged spec resolve (`Missing: 0`).
- **Prisma query shapes:** all 17 new/extended repository queries in `chats.js`, `notifications.js`, `applications.js`, and `invitations.js` pass Prisma Client schema validation (checked against an unreachable DB URL: zero `PrismaClientValidationError`).
- **Rules sweep (§10.2):** no `prisma` import outside `src/repositories/`, no `console.*` in `src/`, no `try/catch` in `src/controllers/notifications.js` or `src/controllers/chats.js`, every route has `@desc`/`@route`/`@access` (3/3 notifications, 5/5 chats), message content is never logged, and admins have no chat access on any route or policy branch.
- **Pending environment-dependent check:** `npm run test:integration` was not run because no `.env.test` is configured locally. [tests/integration/communication.integration.test.js](../../tests/integration/communication.integration.test.js) is ready for PostgreSQL integration runs and CI.
- **Schema:** no change (`Chat @@unique([client_id, provider_id])`, `Message` composite PK `(chat_id, msg_id)` + `read_at` + `noti_id`, and Phase 0 indexes already exist).

---

## Added & Modified Files

### 1. Constants & Repositories (`src/utils/`, `src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/utils/constants.js](../../src/utils/constants.js) | Modified | Added `PAGINATION.CHAT_MESSAGES_LIMIT` (`30`). |
| [src/repositories/notifications.js](../../src/repositories/notifications.js) | Extended | Kept Phase 0 `create` and `attach`. Added `listForRecipient`, `countUnread`, `findUnreadByLink`, `markRead`, and `markReadByLink`. |
| [src/repositories/chats.js](../../src/repositories/chats.js) | Added | Simple Prisma queries with minimal projections (`participantUserSelect`, `chatParticipantsInclude`): `findById`, `findByParticipants`, `listForUser`, `listMessages`, `openOrGet` (idempotent with `P2002` race fallback returning `{ chat, created }`), `createMessage`, `attachNotification`, and `markCounterpartRead`. |
| [src/repositories/applications.js](../../src/repositories/applications.js) | Extended | Added `existsBetween(clientId, providerId, db)`. |
| [src/repositories/invitations.js](../../src/repositories/invitations.js) | Extended | Added `existsBetween(clientId, providerId, db)`. |

### 2. Policies (`src/policies/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/notifications.js](../../src/policies/notifications.js) | Added | `notificationScopeFor(viewer)` — always scopes strictly to `viewer.u_id` (no admin override). |
| [src/policies/chats.js](../../src/policies/chats.js) | Added | `relationToChat` (participant/none only — no admin relation), `canViewChat`, `chatScopeFor` (throws 403 for admins/unknown roles), `canStartChat` (single source of truth for Rule 5), and `counterpartOf`. |
| [src/policies/providers.js](../../src/policies/providers.js) | Extended | Added `permissions.canChat` computed via `canStartChat`. |
| [src/policies/contracts.js](../../src/policies/contracts.js) | Extended | Delegated `permissions.canChat` to `canStartChat`. |

### 3. Validations (`src/validations/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/validations/notificationValidator.js](../../src/validations/notificationValidator.js) | Added | `notificationIdParams` and `listNotificationsQuery` (`paginationQuery` + optional `NotificationStatus`). |
| [src/validations/chatValidator.js](../../src/validations/chatValidator.js) | Added | `chatIdParams`, `listMessagesQuery` (optional coerced `before` date, `limit` 1–100 default 30), `openChatSchema` (exactly one of `provider_id` / `client_id`), and `sendMessageSchema` (`requiredText('Message', 4000)`). |

### 4. Services (`src/services/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/notifications.js](../../src/services/notifications.js) | Extended | Kept `notify` and `notifyMany`. Added `listMine`, `unreadCount`, and `markRead` (count 0 → 404 `NotFoundError('Notification')`). |
| [src/services/chats.js](../../src/services/chats.js) | Added | `listChats` (sorted by latest activity), `openChat` (role/field check 400, Rule 5 check 404/403, idempotent `{ chat, created }`), `listMessages` (cursor pagination + `isMine`), `sendMessage` (holds all logic ready for Socket.IO, 409 on closed chat, burst-deduplicated `NEW_MESSAGE` notification + `attachNotification` in one transaction, never logs content), and `markChatRead` (transaction marking counterpart messages read + related `NEW_MESSAGE` notification read). |

### 5. Controllers, Routes & App Wiring

| File | Action | Purpose |
|---|---|---|
| [src/controllers/notifications.js](../../src/controllers/notifications.js) | Added | Thin handlers: `listMine`, `unreadCount`, `markRead`. |
| [src/controllers/chats.js](../../src/controllers/chats.js) | Added | Thin handlers: `listChats`, `openChat` (`201`/`200`), `listMessages`, `sendMessage` (`201`), `markChatRead`. |
| [src/routes/notifications.js](../../src/routes/notifications.js) | Added | `verifyAuth`: `GET /`, `GET /unread-count` (before `/:notificationId`), `PATCH /:notificationId/read`. |
| [src/routes/chats.js](../../src/routes/chats.js) | Added | `verifyAuth` + `allowedTo(ROLES.CLIENT, ROLES.PROVIDER)`: `GET /`, `POST /`, `GET /:chatId/messages`, `POST /:chatId/messages`, `PATCH /:chatId/read`. |
| [src/app.js](../../src/app.js) | Modified | Mounted `/api/v1/notifications` and `/api/v1/chats`. |

### 6. OpenAPI Documentation (`docs/yaml/`)

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/notifications.yaml](../../docs/yaml/notifications.yaml) | Added | Tag **Notifications**, 3 paths, `NotificationStatus`, `NotificationType`, `Notification`, `UnreadCount`, and response envelopes. |
| [docs/yaml/chats.yaml](../../docs/yaml/chats.yaml) | Added | Tag **Chats** (documents admin blackout), 5 paths, `ChatSummary`, `Chat`, `Message`, `OpenChatRequest` (`oneOf`), `SendMessageRequest`, `MessagesPage`, and response envelopes. |
| [docs/yaml/providers.yaml](../../docs/yaml/providers.yaml) | Modified | Added `canChat` to `ProviderPermissions`. |

### 7. Tests (`tests/`)

| File | Kind | Coverage |
|---|---|---|
| [tests/unit/notificationValidator.test.js](../../tests/unit/notificationValidator.test.js) | Unit | UUID params, pagination defaults, `NotificationStatus` enum validation. |
| [tests/unit/chatValidator.test.js](../../tests/unit/chatValidator.test.js) | Unit | Exactly one of `provider_id`/`client_id`, trimmed 1–4000 char message content, `limit` default 30, `before` date coercion. |
| [tests/unit/chatsPolicy.test.js](../../tests/unit/chatsPolicy.test.js) | Unit | `notificationScopeFor`, `relationToChat` (never admin), `chatScopeFor` (403 for admin), full `canStartChat` matrix, `counterpartOf`. |
| [tests/unit/notificationsService.test.js](../../tests/unit/notificationsService.test.js) | Extended | Added `listMine`, `unreadCount`, and `markRead` (own 200 / foreign 404). |
| [tests/unit/chatsService.test.js](../../tests/unit/chatsService.test.js) | Unit | Activity sorting, idempotent open (`created` true/false), 400/403/404/409 errors, burst notification deduplication & re-notification after `markChatRead`, `isMine` + `nextCursor`, content never logged. |
| [tests/unit/notificationsRoutes.test.js](../../tests/unit/notificationsRoutes.test.js) | Unit | 401/400 checks, `/unread-count` route precedence across all roles, controller delegation. |
| [tests/unit/chatsRoutes.test.js](../../tests/unit/chatsRoutes.test.js) | Unit | 401 without cookie, **403 for moderator and super admin on all 5 routes**, 400 validation, 201/200 status codes. |
| [tests/unit/providersPolicy.test.js](../../tests/unit/providersPolicy.test.js) | Updated | Asserts `canChat` across verified/unverified/suspended providers and all viewer roles. |
| [tests/unit/providersService.test.js](../../tests/unit/providersService.test.js) | Updated | Asserts `canChat: true` in `getProvider` permissions for client viewer. |
| [tests/unit/contractsPolicy.test.js](../../tests/unit/contractsPolicy.test.js) | Updated | Asserts `canChat` delegation to `canStartChat` (including `providerVerified: false`). |
| [tests/unit/swagger.test.js](../../tests/unit/swagger.test.js) | Updated | Added all 8 `/api/v1/notifications*` and `/api/v1/chats*` paths. |
| [tests/integration/communication.integration.test.js](../../tests/integration/communication.integration.test.js) | Integration | End-to-end PostgreSQL test for chat initiation rules, burst notifications, cursor pagination, read transactions, admin 403 blackout, `canChat` on provider profile, and personal notifications. |
