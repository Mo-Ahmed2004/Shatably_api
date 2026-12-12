# Phase 4 — Delivery (Contracts & Milestones)

| | |
|---|---|
| **Depends on** | [Phase 3](phase-3-hiring.md) (contracts are created on acceptance) |
| **Unlocks** | Phase 5 (payments exist only for `COMPLETED` milestones), Phase 6 (reviews and portfolio need `COMPLETED` contracts) |
| **Main plan** | [§7.6 Contracts & milestones](../features_implementation_plan.md#76-contracts--milestones-contracts) · [§8.2 Contract details](../features_implementation_plan.md#82-contract-details) · [§9.1 Hiring flow](../features_implementation_plan.md#91-hiring-flow-end-to-end) · [§15 Business rules](../features_implementation_plan.md#15-business-rules) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) |

---

## 1. Scope

| Method & Path | Who | Summary |
|---|---|---|
| `GET /contracts` | any | Scoped list: client → contracts on own posts; provider → own; admin → all |
| `GET /contracts/:contractId` | any | Shared contract-details screen (main plan §8.2) |
| `PATCH /contracts/:contractId/status` | admin | `TERMINATED`, or force `COMPLETED` |
| `PATCH /contracts/:contractId/milestones/:milestoneId/status` | client, provider, admin | Milestone status machine |

**Extension to Phase 1:** `GET /providers/:providerId` shows contact info to a client who shares a contract with that provider (`canSeeContact` ctx `hasContract`).

### Business rules applied here

- **Milestone "done" needs client confirmation.** The provider moves a milestone to `SUBMITTED`; only the client (or an admin) moves `SUBMITTED → COMPLETED` or `REJECTED`.
- **A payment exists only for a `COMPLETED` milestone.** The `Payment` row is created in the **same transaction** as `SUBMITTED → COMPLETED`, with `fee_percent = PLATFORM_FEE_PERCENT` and `status = UNPAID`. No endpoint creates payments directly.
- **Auto-complete.** When every milestone of a contract is `COMPLETED`, the contract becomes `COMPLETED` (`system`). When every contract of a post is `COMPLETED` and the post is `IN_PROGRESS`, the post becomes `COMPLETED` (`system`).
- Milestones change **only while the contract is `ACTIVE`**.

---

## 2. Discovery & Reuse

- Extend `repositories/contracts.js` (created in Phase 3 with `create`).
- Milestones belong to applications (`milestones.app_id`). The contract router owns their status endpoint, but queries go through a **new `repositories/milestones.js`**.
- Create a **minimal `repositories/payments.js`** with `create` + `findByMilestoneIds`. Phase 5 extends it.
- `postRepo.updateStatusGuarded`, `TRANSITIONS.contract` / `milestone` / `jobPost`, `runInTransaction`, `notify`, `PLATFORM_FEE_PERCENT`.
- The fee calculation is needed here (contract details) and in Phase 5 (payments) → put it in **`src/utils/money.js`** now (ImplementationRules §7.2).

---

## 3. Schema

No change (Phase 0 added `MilestoneStatus.COMPLETED` and `contracts.created_at`).

---

## 4. Repositories & Utils

### `utils/money.js`

```js
import { Prisma } from '@prisma/client';
// Decimal-safe: never use JS floats for money
export const feeAmount = (amount, feePercent) => new Prisma.Decimal(amount).mul(feePercent).div(100).toDecimalPlaces(2);
export const totalAmount = (amount, feePercent) => new Prisma.Decimal(amount).add(feeAmount(amount, feePercent)).toDecimalPlaces(2);
export const formatMoney = (decimal) => new Prisma.Decimal(decimal).toFixed(2);
```

### `repositories/contracts.js` (extend)

```js
// Projections
const contractDetailsInclude = {
  application: {
    select: {
      app_id: true, bid: true, start_date: true, duration: true, provider_id: true,
      jobPost: { select: { post_id: true, title: true, posted_by: true, status: true } },
      provider: { select: { user: { select: { u_id: true, fname: true, lname: true, phone_num: true, email: true } } } },
      milestones: { orderBy: { due_date: 'asc' }, include: { payment: true } },
    },
  },
};

// Find / List
export const findDetails = (c_id, db = prisma) => db.contract.findUnique({ where: { c_id }, include: contractDetailsInclude });
export const list = async ({ clientId, providerId, status, page, limit }) => { /* where on application.provider_id / application.jobPost.posted_by */ };
export const countActiveOrIncompleteForPost = (post_id, db = prisma) =>
  db.contract.count({ where: { application: { post_id }, status: { not: 'COMPLETED' } } });
export const existsBetween = (clientId, providerId, db = prisma) =>
  db.contract.count({ where: { application: { provider_id: providerId, jobPost: { posted_by: clientId } } } }).then((n) => n > 0);

// Update
export const updateStatusGuarded = (c_id, from, to, db = prisma) => db.contract.updateMany({ where: { c_id, status: from }, data: { status: to } });
```

The client's user details come through `jobPost.client.user`; include it the same way for the provider viewer's `counterpart`.

The list returns `progress` data: include `milestones: { select: { status: true } }` and compute `completed/total` in the service.

### `repositories/milestones.js` (new)

| Function | Prisma |
|---|---|
| `findById(m_id, db)` | `findUnique` with `payment` |
| `updateStatusGuarded(m_id, from, to, db)` | `updateMany({ where: { m_id, status: from } })` |
| `countNotCompleted(app_id, db)` | `count({ where: { app_id, status: { not: 'COMPLETED' } } })` |

### `repositories/payments.js` (new, minimal)

`create({ milestone_id, fee_percent }, db)` → `db.payment.create({ data: { milestone_id, fee_percent } })` (default status `UNPAID`).

---

## 5. Policy: `policies/contracts.js`

| Function | Rule |
|---|---|
| `relationToContract(viewer, contract)` | `admin`; `client` if `viewer.u_id === contract.application.jobPost.posted_by`; `provider` if `viewer.u_id === contract.application.provider_id`; `none`. These names match the `milestone` actors in `TRANSITIONS`. |
| `canViewContract` | `rel !== 'none'` (non-participants → 404) |
| `contractScopeFor(viewer)` | client → `{ clientId }`; provider → `{ providerId }`; admin → `{}` |
| `milestonePermissions(viewer, contract, milestone)` | `{ allowedStatuses: contract.status === 'ACTIVE' ? allowedNextStatuses('milestone', milestone.status, rel) : [], canUploadPayment: rel === 'client' && ['UNPAID', 'REJECTED'].includes(milestone.payment?.status) }` |
| `contractPermissions(viewer, contract, ctx)` | `{ canChangeStatus: rel === 'admin' && contract.status === 'ACTIVE', canChat: rel === 'client' \|\| rel === 'provider', canReview: false }` (Phase 6 sets `canReview`) |

### `policies/providers.js` (extend)

`canSeeContact` now receives the real `hasContract`.

---

## 6. Service: `services/contracts.js`

Logger: `module: 'contracts'`.

| Function | Behaviour |
|---|---|
| `listContracts(viewer, query)` | Scope wins. Each item: `c_id`, `status`, `created_at`, post title, `counterpart` (name), `progress: { completed, total }`. |
| `getContract(viewer, contractId)` | Load (404 if missing or hidden). Response = main plan §8.2. `counterpart` is computed (the provider for a client, the client for a provider; admins get both as `client` and `provider`). Contact info for the counterpart is allowed (both are parties). Each milestone: `payment` is `null` unless the milestone is `COMPLETED`, else `{ p_id, status, fee_amount, total_amount }` via `utils/money.js`, plus `permissions`. |
| `changeContractStatus(viewer, contractId, { status, reason })` | Load (404). `assertTransition('contract', from, to, ACTORS.ADMIN)`. Transaction: guarded update (count 0 → 409). On `COMPLETED`, run `completePostIfDone`. Notify the client and the provider with type `POST_STATUS` (there is no contract-specific type); the message names the post, the new contract status and the `reason`. Log `info` `{ adminId, contractId, from, to }`. |
| `changeMilestoneStatus(viewer, contractId, milestoneId, { status, reason })` | Load the contract (404 if hidden). The milestone must belong to `contract.app_id` (else 404 `NotFoundError('Milestone')`). Contract ≠ `ACTIVE` → 409 `'Milestones can only change while the contract is active'`. `actor = relationToContract`. `assertTransition('milestone', from, status, actor)`. Transaction: `updateStatusGuarded` (count 0 → 409 `'Milestone status was changed by someone else, reload and try again'`) + `MILESTONE_EFFECTS[status]`. Log `info` `{ actorId, contractId, milestoneId, from, to }`. |

**`MILESTONE_EFFECTS`** (inside the same `tx`)

| → Status | Effects |
|---|---|
| `IN_PROGRESS` | Notify the client (`MILESTONE_STATUS`, attach milestone). |
| `SUBMITTED` | Notify the client to confirm. |
| `REJECTED` | Notify the provider with `reason`. |
| `COMPLETED` | `paymentRepo.create({ milestone_id, fee_percent: PLATFORM_FEE_PERCENT })`. Notify the provider (milestone confirmed) and the client (`PAYMENT_STATUS`, "Payment of <total> due", link `/contracts/<id>`). Then `countNotCompleted(app_id) === 0` → `contracts.updateStatusGuarded(ACTIVE → COMPLETED)` (`assertTransition('contract', 'ACTIVE', 'COMPLETED', ACTORS.SYSTEM)`) → notify both parties (client can now review) → `completePostIfDone(post_id, tx)`. |

`completePostIfDone(post_id, tx)`: if `countActiveOrIncompleteForPost === 0` and the post is `IN_PROGRESS` → `postRepo.updateStatusGuarded(IN_PROGRESS → COMPLETED)` (`system`).

### `services/providers.js` (extend `getProvider`)

When the viewer is a client: `ctx.hasContract = await contractRepo.existsBetween(viewer.u_id, providerId)`.

---

## 7. Validation: `validations/contractValidator.js`

```js
export const contractIdParams = uuidParams('contractId');
export const milestoneParams = uuidParams('contractId', 'milestoneId');
export const listContractsQuery = paginationQuery.extend({ status: z.enum(Object.values(ContractStatus)).optional() });
export const contractStatusSchema = statusBody(ContractStatus);
export const milestoneStatusSchema = statusBody(MilestoneStatus);
```

---

## 8. Controller: `controllers/contracts.js`

`listContracts`, `getContract`, `changeContractStatus`, `changeMilestoneStatus` (returns `{ milestone, contract: { status } }` so the UI can refresh progress without another call).

---

## 9. Routes: `routes/contracts.js` (mount `/api/v1/contracts`, `router.use(verifyAuth)`)

| Route | Chain | `@access` |
|---|---|---|
| `GET /` | `validate({ query: listContractsQuery })` | Private (Authenticated) |
| `GET /:contractId` | `validate({ params: contractIdParams })` | Private (Authenticated) |
| `PATCH /:contractId/status` | `requireAdminRole(), validate({ params: contractIdParams, body: contractStatusSchema })` | Private (Admin - Moderator, Super Admin) |
| `PATCH /:contractId/milestones/:milestoneId/status` | `allowedTo(ROLES.CLIENT, ROLES.PROVIDER, ROLES.ADMIN), validate({ params: milestoneParams, body: milestoneStatusSchema })` | Private (Authenticated) |

Phase 6 adds `POST /:contractId/review` to this router.

---

## 10. Tests

### Unit

| File | Must cover |
|---|---|
| `contractValidator.test.js` | Enum + UUID validation. |
| `contractsPolicy.test.js` | Relation from both sides; `canViewContract` false for an unrelated client/provider. `milestonePermissions`: provider on PENDING → `[IN_PROGRESS, SUBMITTED]`; client on SUBMITTED → `[COMPLETED, REJECTED]`; any viewer on a TERMINATED contract → `[]`. `canUploadPayment` only for the client with an UNPAID/REJECTED payment. |
| `utils.test.js` (extend) | `feeAmount(4000, 10) = 400.00`, `totalAmount = 4400.00`, rounding (`333.33 × 7.5%`). |
| `contractsService.test.js` | Provider tries COMPLETED → 403. Client tries SUBMITTED → 403. Milestone from another contract → 404. Contract not ACTIVE → 409. `COMPLETED` creates exactly one payment with `PLATFORM_FEE_PERCENT` **in the same `tx`**. Last milestone completes the contract and then the post; when another contract on the post is still ACTIVE, the post stays IN_PROGRESS. `getContract` returns `payment: null` for non-COMPLETED milestones. Guarded count 0 → 409. |
| `providersService.test.js` | A client with a contract sees contact info; without one doesn't. |
| `contractsRoutes.test.js` | 401/403/400 wiring; a moderator can terminate. |
| `swagger.test.js` | Add the 4 paths. |

### Integration: `delivery.integration.test.js`

Seed through the API from Phase 3 (post → apply with 2 milestones → accept), then:

1. Provider: Ms1 `IN_PROGRESS` → `SUBMITTED`. Client: `REJECTED` (reason) → provider re-submits → client `COMPLETED` → one `payments` row (`UNPAID`, fee 10).
2. `GET /contracts/:id` as the client: Ms1 has `payment.total_amount`, `canUploadPayment: true`; Ms2 `payment: null`.
3. Complete Ms2 → contract `COMPLETED` and post `COMPLETED`.
4. An unrelated provider gets 404 on the contract. An admin terminates another active contract → milestone changes are then 409.

---

## 11. Swagger: `docs/yaml/contracts.yaml`

Tag **Contracts**. Schemas:

- `ContractListItem` (with `progress`), `ContractDetails` (exactly the §8.2 shape), `Counterpart`
- `MilestoneView` (`payment` nullable → `PaymentSummary { p_id, status, fee_amount, total_amount }`), `MilestonePermissions`, `ContractPermissions`
- `ContractStatusRequest`, `MilestoneStatusRequest`

Document the 409 cases (contract not active, invalid transition, concurrent change).

---

## 12. Definition of Done

- [ ] Payments are created only inside the `SUBMITTED → COMPLETED` transaction.
- [ ] Contract and post auto-completion is driven only by `system` transitions.
- [ ] Money is computed with `Prisma.Decimal` via `utils/money.js` (no float maths).
- [ ] Unit, integration and Swagger tests green; `contracts.yaml` matches.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
