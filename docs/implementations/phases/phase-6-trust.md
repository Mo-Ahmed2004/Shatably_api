# Phase 6 — Trust (Reviews & Portfolio)

| | |
|---|---|
| **Depends on** | [Phase 4](phase-4-delivery.md) (both features need `COMPLETED` contracts). Independent of Phase 5. |
| **Unlocks** | Phase 8 stats (average rating) |
| **Main plan** | [§7.2 Providers (portfolio)](../features_implementation_plan.md#72-providers-providers-search-public-profile-provider-only-profile-docs-portfolio) · [§7.8 Reviews](../features_implementation_plan.md#78-reviews-reviews) · [§8.2 Contract details](../features_implementation_plan.md#82-contract-details) · [§8.3 Provider profile](../features_implementation_plan.md#83-provider-profile) · [§15 Business rules](../features_implementation_plan.md#15-business-rules) |
| **Rules** | [ImplementationRules.md](../ImplementationRules.md) |

---

## 1. Scope

### Reviews

| Method & Path | Who | Summary |
|---|---|---|
| `POST /contracts/:contractId/review` | client | One review per `COMPLETED` contract |
| `GET /reviews` | any | Filter `providerId`; non-admins only see `PUBLISHED` (admin Reviews tab sees all) |
| `PATCH /reviews/:reviewId` | client | Author edits own review |
| `PATCH /reviews/:reviewId/status` | admin | `PUBLISHED` ⇄ `UNPUBLISHED` |

Every write recomputes `providers.avg_rating` from **published** reviews, in **one** function: `recomputeProviderRating(providerId, tx)`.

### Portfolio (providers router)

| Method & Path | Who | Summary |
|---|---|---|
| `GET /providers/:providerId/portfolio` | any | Portfolio items with images |
| `POST /providers/me/portfolio` | provider | Create an item from an own `COMPLETED` contract (+ images) |
| `PATCH /providers/me/portfolio/:pid` | provider | Edit title / description |
| `DELETE /providers/me/portfolio/:pid` | provider | Delete the item and its images |
| `POST /providers/me/portfolio/:pid/images` | provider | Add images to an own item (total ≤ 10) |
| `DELETE /providers/me/portfolio/:pid/images/:imageId` | provider | Remove one image from an own item |

**Business rule 7:** portfolio items come **only** from completed contracts, through `ContractPortfolio` (one item per contract). There is no free-standing portfolio upload.

**Extensions:** `GET /contracts/:contractId` gets the real `review` and `permissions.canReview`. `GET /providers/:providerId` profile includes the `portfolio` summary (main plan §8.3).

---

## 2. Discovery & Reuse

- `repositories/contracts.js`: `findDetails` (ownership, status, provider id). Add **one** helper `findForProvider(c_id, provider_id)` instead of a new query file.
- `relationToContract` (`policies/contracts.js`): the review author is the contract's `client`; the portfolio owner is its `provider`.
- `uploadImages`, `saveFile` / `deleteFile` / `deleteFiles` / `publicUrl`; `UPLOADS.MAX_PORTFOLIO_IMAGES`. Images go to the **public** Neon bucket (`STORAGE.FOLDERS.PORTFOLIO`); `portfolio_item_images.image_url` stores the object **key**.
- `TRANSITIONS.review`, `runInTransaction`, `notify(NEW_REVIEW)`.
- `resolveMe('providerId')` for `GET /providers/me/portfolio`.
- `addPhotos` / `deletePhoto` (`services/posts.js`, Phase 2): same flow for adding / removing portfolio images.

---

## 3. Schema

No change. `Review.contract_id @unique` (one per contract → P2002 → 409). `ContractPortfolio.contract_id @id` + `pid @unique` (one item per contract).

---

## 4. Repositories

### `repositories/reviews.js` (new)

```js
// Projections
const reviewInclude = {
  contract: {
    select: {
      c_id: true,
      application: {
        select: {
          provider_id: true,
          jobPost: { select: { post_id: true, title: true, posted_by: true, client: { select: { user: { select: { fname: true, lname: true } } } } } },
        },
      },
    },
  },
};

// Find / List
export const findById = (r_id, db = prisma) => db.review.findUnique({ where: { r_id }, include: reviewInclude });
export const findByContract = (contract_id, db = prisma) => db.review.findUnique({ where: { contract_id } });
export const list = async ({ providerId, status, page, limit }) => { /* where contract.application.provider_id; order created_at desc */ };
export const averageRatingForProvider = (provider_id, db = prisma) =>
  db.review.aggregate({ where: { status: 'PUBLISHED', contract: { application: { provider_id } } }, _avg: { rating: true } });

// Create / Update
export const create = ({ contract_id, rating, comment }, db = prisma) => db.review.create({ data: { contract_id, rating, comment }, include: reviewInclude });
export const update = (r_id, data, db = prisma) => db.review.update({ where: { r_id }, data, include: reviewInclude });
export const updateStatusGuarded = (r_id, from, to, db = prisma) => db.review.updateMany({ where: { r_id, status: from }, data: { status: to } });
```

### `repositories/providers.js` (extend)

`updateAvgRating(u_id, avg_rating, db)`.

### `repositories/portfolio.js` (new)

| Function | Prisma |
|---|---|
| `listForProvider(provider_id)` | `portfolioItem.findMany({ where: { contractPortfolio: { contract: { application: { provider_id } } } }, include: { images: true, contractPortfolio: { select: { contract_id: true } } } })` |
| `findWithOwner(pid, db)` | `findUnique` + `contractPortfolio.contract.application.provider_id` + `images` |
| `create({ contract_id, title, description, imageUrls }, db)` | One nested create: `portfolioItem.create({ data: { title, description, images: { create: imageUrls.map((image_url) => ({ image_url })) }, contractPortfolio: { create: { contract_id } } }, include: { images: true } })` |
| `update(pid, data, db)` | `update` |
| `remove(pid, db)` | `delete` (images and `contract_portfolio` cascade) |
| `countImages(pid, db)` | `portfolioItemImage.count({ where: { pid } })` |
| `findImage(id, db)` | `portfolioItemImage.findUnique({ where: { id } })` |
| `addImages(pid, imageUrls, db)` | `portfolioItemImage.createMany({ data: imageUrls.map((image_url) => ({ pid, image_url })) })` |
| `deleteImage(id, db)` | `portfolioItemImage.delete({ where: { id } })` |

---

## 5. Policies

### `policies/reviews.js`

| Function | Rule |
|---|---|
| `relationToReview(viewer, review)` | `admin`; `author` (client = `posted_by`); `subject` (provider = `provider_id`); `public` |
| `canViewReview(viewer, review)` | `PUBLISHED` → everyone; `UNPUBLISHED` → admin or author only (else 404) |
| `reviewScopeFor(viewer)` | admin → `{}` (may filter `status`); others → `{ status: 'PUBLISHED' }` (overrides the query) |
| `reviewPermissions(viewer, review)` | `{ canEdit: rel === 'author', allowedStatuses: allowedNextStatuses('review', status, rel) }` |
| `canReviewContract(viewer, contract, { existingReview })` | `relationToContract === 'client'` && `contract.status === 'COMPLETED'` && `!existingReview` |

### `policies/portfolio.js`

| Function | Rule |
|---|---|
| `isPortfolioOwner(viewer, item)` | `viewer.role === ROLES.PROVIDER && item.contractPortfolio.contract.application.provider_id === viewer.u_id` |

### `policies/contracts.js` (extend)

`contractPermissions` sets `canReview` from `canReviewContract`.

---

## 6. Services

### `services/reviews.js` (logger `module: 'reviews'`)

| Function | Behaviour |
|---|---|
| `recomputeProviderRating(providerId, tx)` | `averageRatingForProvider` → `providerRepo.updateAvgRating(providerId, avg ?? null, tx)`, rounded to 2 decimals (column `Decimal(3,2)`). `debug` log. **The only place** that writes `avg_rating`. |
| `createReview(viewer, contractId, { rating, comment })` | Load the contract (404 if hidden). Not the client → 403 `'Only the client of this contract can review it'`. Status ≠ `COMPLETED` → 409 `'You can review a contract only after it is completed'`. Existing review → 409 `'This contract has already been reviewed'` (P2002 also maps to 409). In `runInTransaction`: `create` → `recomputeProviderRating` → `notify(NEW_REVIEW to the provider, link '/providers/me')`. Log `info` `{ clientId, contractId, reviewId, rating }`. |
| `listReviews(viewer, query)` | `reviewRepo.list({ ...query, ...reviewScopeFor(viewer) })`. Items include the author's first name + last initial, rating, comment, `created_at`, post title. |
| `updateReview(viewer, reviewId, body)` | Load + `canViewReview` (404). Not the author → 403 `'You can only edit your own review'`. Transaction: `update` + `recomputeProviderRating`. Log `info`. |
| `changeReviewStatus(viewer, reviewId, { status, reason })` | Load (404). `assertTransition('review', from, status, ACTORS.ADMIN)`. Transaction: guarded update (count 0 → 409) + `recomputeProviderRating`. Log `info` `{ adminId, reviewId, from, to }`. No notification. |

### `services/portfolio.js` (logger `module: 'portfolio'`)

| Function | Behaviour |
|---|---|
| `listPortfolio(viewer, providerId)` | The provider must be viewable (`canViewProvider` from Phase 1, else 404). Items with `images[].url = publicUrl(key)`. |
| `createItem(viewer, { contract_id, title, description }, files)` | `contractRepo.findForProvider(contract_id, viewer.u_id)` → missing → 404 `NotFoundError('Contract')`. Status ≠ `COMPLETED` → 409 `'Portfolio items can only be created from completed contracts'`. Files > `MAX_PORTFOLIO_IMAGES` → 400. Save images to Neon (`saveFile(buffer, { folder: STORAGE.FOLDERS.PORTFOLIO, originalName, mimeType, visibility: 'public' })`). `portfolioRepo.create` (duplicate contract → P2002 → 409 `'This contract already has a portfolio item'`; pre-check for the friendly message). On DB error, `deleteFiles(keys, 'public')`. Log `info`. |
| `updateItem(viewer, pid, body)` | `findWithOwner` (404). `isPortfolioOwner` false → 404. `update`. |
| `deleteItem(viewer, pid)` | Owner check (404). `remove`, then `deleteFiles(imageKeys, 'public')` after the DB delete succeeds. Log `info`. |
| `addImages(viewer, pid, files)` | No files → 400 `'Upload at least one image'`. Owner check (404). `countImages + files.length > MAX_PORTFOLIO_IMAGES` → 409 `'A portfolio item can have at most 10 images'`. Save the images as in `createItem`, then `portfolioRepo.addImages`. On DB error, `deleteFiles(keys, 'public')` and rethrow. Returns the updated item. Log `info` `{ providerId, pid, count }`. |
| `deleteImage(viewer, pid, imageId)` | Owner check (404). The image must belong to the item (else 404 `NotFoundError('Image')`). Delete the row, then `deleteFile(key, 'public')`. The last image can be removed: an item may have no images. Log `info` `{ providerId, pid, imageId }`. |

### `services/contracts.js` (extend `getContract`)

Load `reviewRepo.findByContract(c_id)` → `review` in the response (main plan §8.2) + `permissions.canReview`.

### `services/providers.js` (extend `getProvider`)

Add `portfolioCount` and the first 3 items (`portfolioRepo.listForProvider` + slice) so the profile renders without a second call. The full list stays on `GET /providers/:providerId/portfolio`.

---

## 7. Validation

### `validations/reviewValidator.js`

```js
export const reviewIdParams = uuidParams('reviewId');
const ratingField = z.coerce.number().int('Rating must be a whole number').min(1, 'Rating must be between 1 and 5').max(5, 'Rating must be between 1 and 5');
export const createReviewSchema = z.object({ rating: ratingField, comment: optionalText('Comment', 2000) });
export const updateReviewSchema = createReviewSchema.partial().refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
export const listReviewsQuery = paginationQuery.extend({
  providerId: z.uuid('providerId must be a valid id').optional(),
  status: z.enum(Object.values(ReviewStatus)).optional(),   // honoured for admins only
});
export const reviewStatusSchema = statusBody(ReviewStatus);
```

### `validations/providerValidator.js` (extend)

```js
export const portfolioParams = uuidParams('pid');
export const portfolioImageParams = uuidParams('pid', 'imageId');
export const createPortfolioSchema = z.object({
  contract_id: z.uuid('contract_id must be a valid id'),
  title: requiredText('Title', 150), description: optionalText('Description', 2000),
});
export const updatePortfolioSchema = createPortfolioSchema.omit({ contract_id: true }).partial()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
```

---

## 8. Controllers

- `controllers/reviews.js`: `createReview` (201), `listReviews`, `updateReview`, `changeReviewStatus`.
- `controllers/providers.js` (extend): `listPortfolio`, `createPortfolioItem` (201), `updatePortfolioItem`, `deletePortfolioItem` (204), `addPortfolioImages` (201), `deletePortfolioImage` (204).

---

## 9. Routes

### `routes/contracts.js` (extend)

| Route | Chain | `@access` |
|---|---|---|
| `POST /:contractId/review` | `allowedTo(ROLES.CLIENT), validate({ params: contractIdParams, body: createReviewSchema })` → `reviews.createReview` | Private (Client) |

### `routes/reviews.js` (mount `/api/v1/reviews`, `router.use(verifyAuth)`)

| Route | Chain | `@access` |
|---|---|---|
| `GET /` | `validate({ query: listReviewsQuery })` | Private (Authenticated) |
| `PATCH /:reviewId` | `allowedTo(ROLES.CLIENT), validate({ params, body: updateReviewSchema })` | Private (Client) |
| `PATCH /:reviewId/status` | `requireAdminRole(), validate({ params, body: reviewStatusSchema })` | Private (Admin - Moderator, Super Admin) |

### `routes/providers.js` (extend; static `/me/portfolio…` before `/:providerId…`)

| Route | Chain | `@access` |
|---|---|---|
| `POST /me/portfolio` | `allowedTo(ROLES.PROVIDER), uploadImages('images', UPLOADS.MAX_PORTFOLIO_IMAGES), validate({ body: createPortfolioSchema })` | Private (Provider) |
| `PATCH /me/portfolio/:pid` | `allowedTo(ROLES.PROVIDER), validate({ params: portfolioParams, body: updatePortfolioSchema })` | Private (Provider) |
| `DELETE /me/portfolio/:pid` | `allowedTo(ROLES.PROVIDER), validate({ params: portfolioParams })` | Private (Provider) |
| `POST /me/portfolio/:pid/images` | `allowedTo(ROLES.PROVIDER), validate({ params: portfolioParams }), uploadImages('images', UPLOADS.MAX_PORTFOLIO_IMAGES)` | Private (Provider) |
| `DELETE /me/portfolio/:pid/images/:imageId` | `allowedTo(ROLES.PROVIDER), validate({ params: portfolioImageParams })` | Private (Provider) |
| `GET /:providerId/portfolio` | `resolveMe('providerId'), validate({ params: providerIdParams })` | Private (Authenticated) |

---

## 10. Tests

### Unit

| File | Must cover |
|---|---|
| `reviewValidator.test.js` | Rating 0/6/4.5 rejected with messages; "4" coerced; empty update → 400. |
| `providerValidator.test.js` | Portfolio create/update schemas. |
| `reviewsPolicy.test.js` | UNPUBLISHED hidden from the subject provider and other users, visible to the author and admin; scope override; `canReviewContract` matrix (non-client, not completed, already reviewed). |
| `portfolioPolicy.test.js` | `isPortfolioOwner` true only for the contract's provider. |
| `reviewsService.test.js` | Every write path calls `recomputeProviderRating` with the same `tx`. Average ignores UNPUBLISHED reviews. No published reviews → `avg_rating` null. Duplicate review → 409. Non-completed contract → 409. Provider editing → 403. |
| `portfolioService.test.js` | Another provider's contract → 404. ACTIVE contract → 409. Second item for the same contract → 409. Uploaded objects deleted when `create` throws; deleting an item deletes its objects (mocked `storage.js`). Adding images: none uploaded → 400; existing + new > 10 → 409; uploaded objects deleted when `addImages` throws. Deleting an image: removes the row and its object; an image of another item → 404. Both → 404 for a non-owner. |
| `reviewsRoutes.test.js` / `providersRoutes.test.js` | Wiring, 401/403/400; `/me/portfolio` not shadowed. |
| `swagger.test.js` | Add the 10 endpoints. |

### Integration: `trust.integration.test.js`

1. From a completed contract (Phase 4 flow): client reviews (5★) → `providers.avg_rating = 5.00` and a `NEW_REVIEW` notification exists.
2. A second completed contract reviewed 3★ → `4.00`. Admin unpublishes the 3★ → `5.00`; `GET /reviews?providerId=` as a client returns 1 item; as admin returns 2.
3. Reviewing the same contract again → 409; reviewing an ACTIVE contract → 409.
4. Provider creates a portfolio item from the completed contract with 2 images → rows in `portfolio_items`, `portfolio_item_images`, `contract_portfolio`; two objects in the fake storage under `shatably-public/portfolio/`. A second item for the same contract → 409. Another provider → 404 on PATCH/DELETE.
5. `GET /contracts/:id` shows the `review` and `permissions.canReview = false` after reviewing.
6. Provider adds 1 image to the item from step 4 → 3 images; deletes one → 2 images and its object is gone from the fake storage. Adding beyond 10 → 409. Another provider → 404 on both.

---

## 11. Swagger

- `docs/yaml/reviews.yaml`: `Review`, `CreateReviewRequest`, `UpdateReviewRequest`, `ReviewStatusRequest`. Includes `POST /api/v1/contracts/{contractId}/review`.
- `providers.yaml` (extend): `PortfolioItem`, `PortfolioImage`, `CreatePortfolioRequest` (multipart: `images[]` + `contract_id`, `title`, `description`), `UpdatePortfolioRequest`, `AddPortfolioImagesRequest` (multipart: `images[]`).
- `contracts.yaml` (extend): `review` (nullable `Review`) and `canReview`.

---

## 12. Definition of Done

- [ ] `avg_rating` is written in exactly one function and only counts published reviews.
- [ ] Portfolio items can only be created from the provider's own completed contracts, one per contract.
- [ ] Portfolio images can be added and removed only by the item's owner, with at most 10 per item.
- [ ] Unit, integration and Swagger tests green; YAML matches.
- [ ] ImplementationRules §10.2 checklist completed; PR opened.
