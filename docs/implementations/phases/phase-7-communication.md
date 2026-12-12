# Phase 7 — Communication (Notifications & Chats)

| | |
|---|---|
| **Depends on** | [Phase 0](phase-0-foundations.md) for notifications; [Phase 1](phase-1-profiles.md) for chats (provider verification). Can run **in parallel with Phases 2–6**. |
| **Unlocks** | The bell and chat icons in the header for every role |
| **Main plan** | [§7.9 Chats](../features_implementation_plan.md#79-chats-chats) · [§7.10 Notifications](../features_implementation_plan.md#710-notifications-notifications) · [§8.5 Chat](../features_implementation_plan.md#85-chat) · [§10 Notifications](../features_implementation_plan.md#10-notifications) · [§15 Business rules](../features_implementation_plan.md#15-business-rules) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) |

---

## 1. Scope

### Notifications (read side; creation already exists since Phase 0)

| Method & Path | Who | Summary |
|---|---|---|
| `GET /notifications` | any | Mine only, filter `status`, newest first, paginated |
| `GET /notifications/unread-count` | any | Bell badge |
| `PATCH /notifications/read-all` | any | Mark all mine as read |
| `PATCH /notifications/:notificationId/read` | any | Owner only (else 404) |

### Chats

| Method & Path | Who | Summary |
|---|---|---|
| `GET /chats` | client, provider | My chats: counterpart summary, last message, unread count |
| `POST /chats` | client, provider | Open-or-get a chat (idempotent) |
| `GET /chats/:chatId/messages` | participant | Cursor pagination `?before=<ISO date>&limit=30` |
| `POST /chats/:chatId/messages` | participant | Send a message |
| `PATCH /chats/:chatId/read` | participant | Mark the counterpart's messages as read |

### Business rules applied here (main plan §15)

- **Rule 5, chat initiation:** a client can open a chat with **any verified provider** (`doc_status = APPROVED`, account `ACTIVE`). A provider can open a chat **only with a client they have an application or invitation with**.
- **Rule 6, admins cannot read chats at all.** No admin role (moderator or super admin) can list chats, read messages or see chat metadata. The chat router is `allowedTo(ROLES.CLIENT, ROLES.PROVIDER)`, and `chatScopeFor` has **no** admin branch.
- `NEW_MESSAGE` notifications are sent only if the recipient has no unread `NEW_MESSAGE` for that chat yet (one notification per conversation burst, not per message).

### Extensions

`permissions.canChat` in `GET /providers/:providerId` (Phase 1) and `GET /contracts/:contractId` (Phase 4). Both are computed by `canStartChat` (below) so the rule exists once.

---

## 2. Discovery & Reuse

- `services/notifications.js` + `repositories/notifications.js` (Phase 0). Extend the **same** files with read functions.
- `providerRepo.isVerified` (Phase 1) for the client → provider rule.
- `repositories/applications.js` / `invitations.js` (Phases 2–3): add **one** small existence query each. If Phase 3 isn't merged yet, these tables still exist, so the queries work. Only the data won't exist until Phase 3.
- `uuidParams`, `paginationQuery`, `requiredText`; `runInTransaction`.

---

## 3. Schema

No change. `Chat @@unique([client_id, provider_id])` makes open-or-get idempotent. `Message` has a composite id `(chat_id, msg_id)`, `read_at` and `noti_id`. Phase 0 added `messages(chat_id, sent_at)` and `notifications(recipient_id, status)` indexes.

---

## 4. Repositories

### `repositories/notifications.js` (extend)

```js
// Find / List
export const listForRecipient = async ({ recipient_id, status, page, limit }) => { /* findMany + count, orderBy created_at desc */ };
export const countUnread = (recipient_id) => prisma.notification.count({ where: { recipient_id, status: 'UNREAD' } });
export const findUnreadByLink = ({ recipient_id, type, link }, db = prisma) =>
  db.notification.findFirst({ where: { recipient_id, type, link, status: 'UNREAD' }, select: { notification_id: true } });

// Update
export const markRead = (notification_id, recipient_id, db = prisma) =>
  db.notification.updateMany({ where: { notification_id, recipient_id }, data: { status: 'READ' } });   // count 0 → 404
export const markAllRead = (recipient_id, db = prisma) =>
  db.notification.updateMany({ where: { recipient_id, status: 'UNREAD' }, data: { status: 'READ' } });
export const markReadByLink = ({ recipient_id, type, link }, db = prisma) =>
  db.notification.updateMany({ where: { recipient_id, type, link, status: 'UNREAD' }, data: { status: 'READ' } });
```

### `repositories/chats.js` (new)

| Function | Prisma |
|---|---|
| `findById(chat_id, db)` | `findUnique` with client/provider `user` summaries (`u_id, fname, lname`) |
| `listForUser({ userId, role })` | `findMany({ where: role === client ? { client_id } : { provider_id }, include: { counterpart user summary, messages: { orderBy: { sent_at: 'desc' }, take: 1 }, _count: { select: { messages: { where: { read_at: null, sender_id: { not: userId } } } } } } })`, ordered by latest message in the service (or `created_at desc` as a fallback) |
| `openOrGet({ client_id, provider_id }, db)` | `upsert({ where: { client_id_provider_id: { client_id, provider_id } }, update: {}, create: { client_id, provider_id } })` |
| `listMessages({ chat_id, before, limit })` | `findMany({ where: { chat_id, ...(before && { sent_at: { lt: before } }) }, orderBy: { sent_at: 'desc' }, take: limit })` |
| `createMessage({ chat_id, sender_id, content }, db)` | `message.create` |
| `attachNotification({ chat_id, msg_id }, notification_id, db)` | `message.update({ where: { chat_id_msg_id: { chat_id, msg_id } }, data: { noti_id } })` |
| `markCounterpartRead({ chat_id, readerId }, db)` | `message.updateMany({ where: { chat_id, read_at: null, sender_id: { not: readerId } }, data: { read_at: new Date() } })` |

### `repositories/applications.js` / `invitations.js` (extend)

`existsBetween(clientId, providerId)` → `count({ where: { provider_id: providerId, jobPost: { posted_by: clientId } } }) > 0`.

---

## 5. Policies

### `policies/notifications.js`

`notificationScopeFor(viewer)` → `{ recipient_id: viewer.u_id }` (no admin branch: notifications are personal for everyone, admins included).

### `policies/chats.js`

| Function | Rule |
|---|---|
| `relationToChat(viewer, chat)` | `participant` if `viewer.u_id` is `chat.client_id` or `chat.provider_id`; otherwise `none`. **There is no `admin` relation.** |
| `canViewChat` | `rel === 'participant'` (else 404) |
| `chatScopeFor(viewer)` | client → `{ userId, role: 'client' }`; provider → `{ userId, role: 'provider' }`; anything else → throw `AppError('You do not have permission to perform this action', 403)` (defence in depth behind the route guard) |
| `canStartChat(viewer, target, ctx)` | client → provider: `ctx.providerVerified`. provider → client: `ctx.hasApplicationOrInvitation`. Same role or admin: `false`. Pure; the service loads `ctx`. |
| `counterpartOf(viewer, chat)` | Returns the other participant (for `isMine` and list summaries) |

### `policies/providers.js` / `policies/contracts.js` (extend)

`permissions.canChat` = `canStartChat(viewer, provider, ctx)` (provider profile) / participant check (contract). Both reuse `canStartChat`.

---

## 6. Services

### `services/notifications.js` (extend; logger `module: 'notifications'`)

| Function | Behaviour |
|---|---|
| `listMine(viewer, query)` | `{ items, meta }` |
| `unreadCount(viewer)` | `{ count }` |
| `markRead(viewer, notificationId)` | `markRead` count 0 → 404 `NotFoundError('Notification')` (someone else's notification is indistinguishable from a missing one) |
| `markAllRead(viewer)` | Returns `{ updated: count }`. `debug` log. |

### `services/chats.js` (logger `module: 'chats'`)

| Function | Behaviour |
|---|---|
| `listChats(viewer)` | `chatScopeFor` → `listForUser`. Items: `chat_id`, `counterpart { u_id, name }`, `lastMessage { content, sent_at, isMine }`, `unreadCount`, sorted by last activity. |
| `openChat(viewer, { provider_id, client_id })` | Client must send `provider_id`, provider must send `client_id`; the wrong field → 400 `'Clients open chats with provider_id; providers open chats with client_id'`. Build `ctx` (`providerVerified` via `isVerified`, or `hasApplicationOrInvitation` via the two `existsBetween`). `canStartChat` false → **404** `NotFoundError('Provider')` / `NotFoundError('Client')` (don't reveal hidden accounts) for a client; for a provider without a relationship → 403 `'You can only message clients you have an application or invitation with'`. `openOrGet`. Log `info` `{ userId, chatId }` `'Chat opened'` (only when created; otherwise `debug`). Returns `{ chat }`; 201 when created, 200 when it already existed (the service returns `{ chat, created }`). |
| `listMessages(viewer, chatId, { before, limit })` | Load + `canViewChat` (404). Items newest first, each with `isMine = sender_id === viewer.u_id`; `nextCursor = last item's sent_at` when `items.length === limit`. |
| `sendMessage(viewer, chatId, { content })` | Load + `canViewChat` (404). Counterpart id is `null` (account deleted) → 409 `'This conversation is closed'`. In `runInTransaction`: `createMessage` → `findUnreadByLink({ recipient_id: counterpart, type: NEW_MESSAGE, link: '/chats/<chatId>' })` → if none: `notify(...)` + `attachNotification`. Log `debug` (message content is **never** logged). Returns `{ message }` with `isMine: true`. **This function is what a future Socket.IO handler calls** (main plan §7.9), so no logic may live in the controller. |
| `markChatRead(viewer, chatId)` | Load + `canViewChat` (404). Transaction: `markCounterpartRead` + `markReadByLink` (`NEW_MESSAGE`, `/chats/<chatId>`). Returns `{ updated }`. |

---

## 7. Validation

### `validations/notificationValidator.js`

```js
export const notificationIdParams = uuidParams('notificationId');
export const listNotificationsQuery = paginationQuery.extend({ status: z.enum(Object.values(NotificationStatus)).optional() });
```

### `validations/chatValidator.js`

```js
export const chatIdParams = uuidParams('chatId');
export const openChatSchema = z.object({
  provider_id: z.uuid('provider_id must be a valid id').optional(),
  client_id: z.uuid('client_id must be a valid id').optional(),
}).refine((b) => Boolean(b.provider_id) !== Boolean(b.client_id), 'Send exactly one of provider_id or client_id');
export const listMessagesQuery = z.object({
  before: z.coerce.date({ error: 'before must be a valid date' }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const sendMessageSchema = z.object({ content: requiredText('Message', 4000) });
```

---

## 8. Controllers

- `controllers/notifications.js`: `listMine`, `unreadCount`, `markAllRead`, `markRead`.
- `controllers/chats.js`: `listChats`, `openChat` (`res.status(created ? 201 : 200)`), `listMessages`, `sendMessage` (201), `markChatRead`.

---

## 9. Routes

### `routes/notifications.js` (mount `/api/v1/notifications`, `router.use(verifyAuth)`)

Static routes come **before** `/:notificationId`.

| Order | Route | Chain | `@access` |
|---|---|---|---|
| 1 | `GET /` | `validate({ query: listNotificationsQuery })` | Private (Authenticated) |
| 2 | `GET /unread-count` | — | Private (Authenticated) |
| 3 | `PATCH /read-all` | — | Private (Authenticated) |
| 4 | `PATCH /:notificationId/read` | `validate({ params: notificationIdParams })` | Private (Authenticated) |

### `routes/chats.js` (mount `/api/v1/chats`)

`router.use(verifyAuth, allowedTo(ROLES.CLIENT, ROLES.PROVIDER))`. Admins get 403 on **every** chat route.

| Route | Chain | `@access` |
|---|---|---|
| `GET /` | — | Private (Client, Provider) |
| `POST /` | `validate({ body: openChatSchema })` | Private (Client, Provider) |
| `GET /:chatId/messages` | `validate({ params: chatIdParams, query: listMessagesQuery })` | Private (Client, Provider) |
| `POST /:chatId/messages` | `validate({ params: chatIdParams, body: sendMessageSchema })` | Private (Client, Provider) |
| `PATCH /:chatId/read` | `validate({ params: chatIdParams })` | Private (Client, Provider) |

`Private (Client, Provider)` is the standard `@access` value for chats (ImplementationRules §6).

---

## 10. Tests

### Unit

| File | Must cover |
|---|---|
| `notificationValidator.test.js` / `chatValidator.test.js` | Exactly one of `provider_id`/`client_id`; content trimmed, 0 and 4001 chars rejected; `limit` default 30. |
| `chatsPolicy.test.js` | `relationToChat` never returns admin; `chatScopeFor(admin)` throws 403; `canStartChat` matrix: client→verified ✓, client→unverified ✗, provider→client with application ✓, with invitation ✓, without either ✗, client→client ✗, admin ✗. |
| `notificationsService.test.js` | Someone else's notification → 404; read-all returns the count. |
| `chatsService.test.js` | Open twice → same chat, second `created: false`. Provider without a relationship → 403. Client → unverified provider → 404. Non-participant reading messages → 404. Send creates **one** `NEW_MESSAGE` while unread, none for the second message; after `markChatRead`, the next message notifies again. `isMine` flags. Closed chat → 409. Content never passed to the logger. |
| `chatsRoutes.test.js` | **Admin (moderator and super admin) → 403 on all 5 routes.** 401 without a cookie; 400 on a bad UUID. |
| `notificationsRoutes.test.js` | `/unread-count` and `/read-all` not captured by `/:notificationId`. |
| `swagger.test.js` | Add the 9 paths. |

### Integration: `communication.integration.test.js`

1. Client opens a chat with a verified provider → 201; again → 200 with the same `chat_id`.
2. Provider tries to open a chat with an unrelated client → 403; after applying to that client's post → 201 (needs Phase 3; skip with `t.skip` if the module isn't mounted).
3. Messages: the client sends 3 → the provider has exactly 1 unread `NEW_MESSAGE`. The provider lists messages (`isMine` false), `PATCH /read` → `read_at` set and the notification READ.
4. Seeded super admin: `GET /chats` → 403; `GET /chats/:id/messages` → 403.
5. `GET /notifications/unread-count` matches the DB; `PATCH /read-all` → 0.

---

## 11. Swagger

- `docs/yaml/notifications.yaml`: `Notification` (`type` enum = `NotificationType`, `link`, `status`), `UnreadCount`, list response.
- `docs/yaml/chats.yaml`: `ChatSummary`, `Chat`, `Message` (`isMine`), `OpenChatRequest` (oneOf `provider_id` / `client_id`), `SendMessageRequest`, `MessagesPage` (`items`, `nextCursor`). The tag description states that admins have no access to chats.
- Update `providers.yaml` / `contracts.yaml` permissions with `canChat`.

---

## 12. Definition of Done

- [ ] No route, scope or policy branch lets any admin role read chats or messages.
- [ ] Chat initiation follows rule 5 exactly; `canStartChat` is the single source of the rule.
- [ ] `sendMessage` holds all logic (ready for Socket.IO later).
- [ ] Unit, integration and Swagger tests green.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
