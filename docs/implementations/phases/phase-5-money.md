# Phase 5 — Money (Payments)

| | |
|---|---|
| **Depends on** | [Phase 4](phase-4-delivery.md) (payment rows are created when a milestone becomes `COMPLETED`) |
| **Unlocks** | Phase 8 stats (completed payments, platform fees) |
| **Main plan** | [§7.7 Payments](../features_implementation_plan.md#77-payments-payments) · [§8.2 Contract details](../features_implementation_plan.md#82-contract-details) · [§11 File uploads](../features_implementation_plan.md#11-file-uploads) · [§15 Business rules](../features_implementation_plan.md#15-business-rules) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) |

---

## 1. Scope

| Method & Path | Who | Summary |
|---|---|---|
| `GET /payments` | any | Scoped: client → on own contracts; provider → on own contracts (read-only); admin → all (Payments tab) |
| `POST /payments/:paymentId/verification` | client | Upload one proof image (`UNPAID`/`REJECTED` → `PENDING_VERIFICATION`) |
| `GET /payments/:paymentId/verification` | client (own), admin | Stream the private proof image |
| `PATCH /payments/:paymentId/status` | admin | `COMPLETED` / `REJECTED` |

### Business rules applied here (main plan §15 rule 1)

- The **client pays everything**: the milestone amount (the provider's payment) **plus** the platform fee. The client uploads the proof. We assume the client paid the platform, and **the platform pays the provider itself**. All actual money moves **outside the app**; the app only tracks proofs and statuses.
- `fee_amount = amount × fee_percent / 100`, `total_amount = amount + fee_amount`. These are computed (via `utils/money.js` from Phase 4), never stored. `fee_percent` is frozen on the payment row when it is created.
- A payment exists only for a `COMPLETED` milestone (created in Phase 4). **No endpoint creates payments.**
- The provider only sees payment **status** and amounts. The provider never uploads proofs and never sees the proof image.

---

## 2. Discovery & Reuse

- Extend `repositories/payments.js` (created in Phase 4 with `create`).
- `utils/money.js` (`feeAmount`, `totalAmount`, `formatMoney`), `PLATFORM_FEE_PERCENT`.
- `relationToContract` from `policies/contracts.js`: a payment's parties are its contract's parties. **Reuse it**; don't re-derive client/provider in a new way.
- `uploadImage`, `saveFile` / `deleteFile` / `signedReadUrl` (Phase 0). Proofs go to the **private** Neon bucket (`STORAGE.FOLDERS.PAYMENT_PROOFS`); `payments.verification_img` stores the object **key**.
- `TRANSITIONS.payment`, `assertTransition`, `runInTransaction`, `notify`.

---

## 3. Schema

No change. `Payment` already has `fee_percent`, `verification_img`, `approved_by_admin_id`, `status` and `created_at`.

---

## 4. Repository: `repositories/payments.js` (extend)

```js
// Projections
const paymentInclude = {
  milestone: {
    select: {
      m_id: true, title: true, amount: true, status: true,
      application: {
        select: {
          provider_id: true,
          contract: { select: { c_id: true, status: true } },
          jobPost: { select: { post_id: true, title: true, posted_by: true } },
        },
      },
    },
  },
};

// Find / List
export const findById = (p_id, db = prisma) => db.payment.findUnique({ where: { p_id }, include: paymentInclude });
export const list = async ({ clientId, providerId, status, contractId, page, limit }) => {
  const where = {
    ...(status && { status }),
    ...(clientId && { milestone: { application: { jobPost: { posted_by: clientId } } } }),
    ...(providerId && { milestone: { application: { provider_id: providerId } } }),
    ...(contractId && { milestone: { application: { contract: { c_id: contractId } } } }),
  };
  // findMany + count in prisma.$transaction([...]), orderBy created_at desc, toPage
};

// Update
export const setProofGuarded = (p_id, fromStatuses, verification_img, db = prisma) =>
  db.payment.updateMany({ where: { p_id, status: { in: fromStatuses } }, data: { verification_img, status: 'PENDING_VERIFICATION' } });
export const reviewGuarded = (p_id, from, { status, approved_by_admin_id }, db = prisma) =>
  db.payment.updateMany({ where: { p_id, status: from }, data: { status, approved_by_admin_id } });
```

When `clientId` and `contractId` are both present, merge the nested `milestone.application` objects (don't overwrite one with the other). Build `where.milestone.application` once.

---

## 5. Policy: `policies/payments.js`

Use `relationToContract` on a contract-shaped view of the payment, so roles mean the same thing everywhere:

| Function | Rule |
|---|---|
| `relationToPayment(viewer, payment)` | `admin`; `client` if `posted_by === viewer.u_id`; `provider` if `provider_id === viewer.u_id`; `none` |
| `canViewPayment` | `rel !== 'none'` |
| `canViewProof(viewer, payment)` | `client` or `admin` (**not** the provider) |
| `paymentPermissions(viewer, payment)` | `{ canUploadProof: rel === 'client' && ['UNPAID', 'REJECTED'].includes(status), canViewProof: canViewProof(...) && Boolean(payment.verification_img), allowedStatuses: allowedNextStatuses('payment', status, rel) }` |
| `paymentScopeFor(viewer)` | client → `{ clientId }`; provider → `{ providerId }`; admin → `{}` |

Move `canUploadPayment` in `policies/contracts.js` (Phase 4) to call `paymentPermissions(...).canUploadProof`, so the rule lives **once**.

---

## 6. Service: `services/payments.js`

Logger: `module: 'payments'`.

| Function | Behaviour |
|---|---|
| `listPayments(viewer, query)` | Scope wins. Each item: `p_id`, `status`, `created_at`, `fee_percent`, `milestone { m_id, title, amount }`, post title, `contract_id`, `fee_amount`, `total_amount` (strings with 2 decimals), `permissions`. **Never** return `verification_img` paths; return `hasProof: Boolean(verification_img)`. |
| `uploadProof(viewer, paymentId, file)` | No file → 400 `'Upload one proof-of-payment image'`. Load + `canViewPayment` (404). Not the client → 403 `'Only the client can upload payment proof'`. Status ∉ `UNPAID, REJECTED` → 409 `'Proof can only be uploaded for unpaid or rejected payments'`. `assertTransition('payment', from, 'PENDING_VERIFICATION', ACTORS.SYSTEM)`. `saveFile(buffer, { folder: STORAGE.FOLDERS.PAYMENT_PROOFS, originalName, mimeType, visibility: 'private' })`. `setProofGuarded` (count 0 → `deleteFile(newKey, 'private')` → 409 `'Payment status was changed by someone else, reload and try again'`). After success, `deleteFile(previousKey, 'private')` if there was a previous proof. Log `info` `{ clientId, paymentId }` `'Payment proof uploaded'`. No admin notification (the admin tab lists `PENDING_VERIFICATION`). |
| `getProofFile(viewer, paymentId)` | Load (404). `canViewProof` false → 404 (the provider can't learn the file exists). No `verification_img` → 404 `NotFoundError('Payment proof')`. Returns `signedReadUrl(verification_img)` (presigned, valid `STORAGE_SIGNED_URL_TTL_SECONDS`). |
| `reviewPayment(viewer, paymentId, { status, reason })` | Load (404). `assertTransition('payment', from, status, ACTORS.ADMIN)` (covers `PENDING_VERIFICATION → COMPLETED/REJECTED` and the admin correction `COMPLETED → REJECTED`). In `runInTransaction`: `reviewGuarded` (count 0 → 409) + `REVIEW_EFFECTS[status]`. Log `info` `{ adminId, paymentId, from, to }` `'Payment reviewed'`. |

**`REVIEW_EFFECTS`** (same `tx`)

| → Status | Effects |
|---|---|
| `COMPLETED` | `approved_by_admin_id = viewer.u_id`. Notify the **client** (`PAYMENT_STATUS`, "Your payment of <total> for '<milestone>' was verified", attach payment). Notify the **provider** (`PAYMENT_STATUS`, "Payment for '<milestone>' was received; the platform will pay you <amount>"). |
| `REJECTED` | Notify the **client** with `reason` ("Please upload a new proof"). If rejecting a previously `COMPLETED` payment (correction), also notify the provider that the payment is no longer confirmed. |

---

## 7. Validation: `validations/paymentValidator.js`

```js
export const paymentIdParams = uuidParams('paymentId');
export const listPaymentsQuery = paginationQuery.extend({
  status: z.enum(Object.values(PaymentStatus)).optional(),
  contractId: z.uuid('contractId must be a valid id').optional(),
});
export const paymentStatusSchema = statusBody(PaymentStatus)
  .refine((b) => b.status !== 'REJECTED' || Boolean(b.reason), { path: ['reason'], message: 'A reason is required when rejecting a payment' });
```

---

## 8. Controller: `controllers/payments.js`

`listPayments`, `uploadProof` (`req.file`, returns `{ payment }`), `getProofFile` (`res.redirect(302, url)` to the presigned Neon URL), `reviewPayment`.

---

## 9. Routes: `routes/payments.js` (mount `/api/v1/payments`, `router.use(verifyAuth)`)

| Route | Chain | `@access` |
|---|---|---|
| `GET /` | `validate({ query: listPaymentsQuery })` | Private (Authenticated) |
| `POST /:paymentId/verification` | `allowedTo(ROLES.CLIENT), validate({ params: paymentIdParams }), uploadImage('proof')` | Private (Client) |
| `GET /:paymentId/verification` | `allowedTo(ROLES.CLIENT, ROLES.ADMIN), validate({ params: paymentIdParams })` | Private (Client, Admin) |
| `PATCH /:paymentId/status` | `requireAdminRole(), validate({ params: paymentIdParams, body: paymentStatusSchema })` | Private (Admin - Moderator, Super Admin) |

---

## 10. Tests

### Unit

| File | Must cover |
|---|---|
| `paymentValidator.test.js` | REJECTED without a reason → 400 message; status enum; UUIDs. |
| `paymentsPolicy.test.js` | Relation; the provider can view the payment but **not** the proof; `canUploadProof` only for the client on UNPAID/REJECTED; admin `allowedStatuses` from PENDING_VERIFICATION = `[COMPLETED, REJECTED]`, from COMPLETED = `[REJECTED]`; scopes. |
| `paymentsService.test.js` | Provider upload → 403. Upload on PENDING_VERIFICATION or COMPLETED → 409. Upload replaces the old proof file (old deleted after success; new deleted on guarded failure). Approve sets `approved_by_admin_id` and notifies both client and provider in the same tx. Reject notifies the client with the reason. List items carry `fee_amount`/`total_amount` strings and never the proof path. Proof stream for the provider → 404. |
| `contractsPolicy.test.js` | Still green after `canUploadPayment` delegates to the payments policy. |
| `paymentsRoutes.test.js` | 401/403/400 wiring; multipart with a wrong MIME type → 400; a provider on `GET …/verification` → 403 at the route level. |
| `swagger.test.js` | Add the 4 paths. |

### Integration: `payments.integration.test.js`

Use the Phase 4 flow to reach a `COMPLETED` milestone, then:

1. Client `GET /payments` → one `UNPAID` item with `total_amount = amount × 1.10`.
2. Provider `POST …/verification` → 403. Client uploads a PNG → `PENDING_VERIFICATION`; the object exists in the fake storage under `shatably-private/payment-proofs/`.
3. Provider `GET …/verification` → 403; admin → `302` whose `Location` is a presigned URL for `shatably-private/payment-proofs/<key>` (check the URL; don't follow it, since storage is faked).
4. Admin rejects without a reason → 400; with a reason → `REJECTED` + client notification.
5. Client re-uploads → `PENDING_VERIFICATION`; the old object is gone from the fake storage. Admin approves → `COMPLETED`, `approved_by_admin_id` set, `PAYMENT_STATUS` notifications for both client and provider.

---

## 11. Swagger: `docs/yaml/payments.yaml`

Tag **Payments**. Schemas:

- `PaymentListItem` (`fee_percent`, `fee_amount`, `total_amount` as 2-decimal strings, `hasProof`, `permissions`)
- `PaymentPermissions`
- `PaymentStatusRequest` (reason required for REJECTED, described in the text)

Upload: `multipart/form-data` with a single `proof` binary field (JPEG/PNG/WebP, ≤ 5 MB). Proof download: `302` with a `Location` header (a presigned Neon URL valid for `STORAGE_SIGNED_URL_TTL_SECONDS`). Describe the payment model in the tag description: client pays amount + fee to the platform; the platform pays the provider outside the app.

---

## 12. Definition of Done

- [ ] Only clients upload proofs; providers never see proof images.
- [ ] No endpoint creates payments; amounts are computed with `Prisma.Decimal`.
- [ ] The rule "client may upload proof" exists once (`paymentPermissions`) and is reused by contract details.
- [ ] Unit, integration and Swagger tests green; `payments.yaml` matches.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
