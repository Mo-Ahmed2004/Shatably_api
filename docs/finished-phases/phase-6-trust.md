# Phase 6 — Trust: Reviews & Portfolio (Implemented)

> **Source plan:** [docs/implementations/phases/phase-6-trust.md](../implementations/phases/phase-6-trust.md)  
> **Public endpoints added:** 10. Reviews: `POST /api/v1/contracts/:contractId/review` and 3 under `/api/v1/reviews`. Portfolio: 6 under `/api/v1/providers`. There is one router per resource and no per-role routes.

## Status & Verification Snapshot

- **Unit & Swagger tests:** `npm run test:unit`: **488/488 passed** with `TZ=UTC` (as in CI). In the Cairo time zone, 1 test that predates this phase fails shortly after midnight (`tests/unit/applicationValidator.test.js:66`, also noted in Phase 5).
- **Integration tests:** **25/25 passed** for all phases, against a disposable local PostgreSQL 19 with every migration applied. CI uses PostgreSQL 16.
- **Swagger static build:** `npm run docs:build` passed with **51 documented paths**. All 470 `$ref` pointers in the merged spec resolve.
- **Rules sweep (§10.2):** no `prisma` import outside `src/repositories/`, no `console.*` in services, no `try/catch` in the controllers, and `@desc` / `@route` / `@access` on every route.
- **Schema:** no change.

---

## Added & Modified Files

### 1. Utilities (`src/utils/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/utils/storage.js](../../src/utils/storage.js) | Modified | Added `saveFiles(files, { folder, visibility })`: stores multer files, returns their keys, and removes what was already stored if one fails. Moved out of `services/posts.js` so posts and portfolio share it. |
| [src/utils/constants.js](../../src/utils/constants.js) | Modified | Added `ACTORS.AUTHOR` / `SUBJECT` / `PUBLIC` (review relations) and `PORTFOLIO_PREVIEW_LIMIT` (3). |

### 2. Repositories (`src/repositories/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/repositories/reviews.js](../../src/repositories/reviews.js) | Added | `findById`, `list` (`providerId`, `status`, newest first), `averageRatingForProvider` (published only), `create`, `update`, `updateStatusGuarded`. |
| [src/repositories/portfolio.js](../../src/repositories/portfolio.js) | Added | `listForProvider` (newest contract first), `findWithOwner`, `countImages`, `findImage`, `create` (item, images and contract link in one nested create), `update`, `remove` (DB cascade), `addImages`, `deleteImage`. |
| [src/repositories/contracts.js](../../src/repositories/contracts.js) | Modified | Added `findForProvider(c_id, provider_id)`. |
| [src/repositories/providers.js](../../src/repositories/providers.js) | Modified | Added `updateAvgRating`. Only `recomputeProviderRating` may call it. |

### 3. Policies (`src/policies/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/policies/reviews.js](../../src/policies/reviews.js) | Added | `relationToReview` (built on `relationToContract`), `canViewReview`, `reviewScopeFor`, `reviewPermissions`, `canReviewContract`. |
| [src/policies/portfolio.js](../../src/policies/portfolio.js) | Added | `isPortfolioOwner`. |
| [src/policies/contracts.js](../../src/policies/contracts.js) | Modified | `contractPermissions.canReview` now comes from `canReviewContract`. |

### 4. Validations (`src/validations/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/validations/reviewValidator.js](../../src/validations/reviewValidator.js) | Added | `reviewIdParams`, `listReviewsQuery`, `createReviewSchema`, `updateReviewSchema`, `reviewStatusSchema`. |
| [src/validations/providerValidator.js](../../src/validations/providerValidator.js) | Modified | Added `portfolioParams`, `portfolioImageParams`, `createPortfolioSchema`, `updatePortfolioSchema`. |

### 5. Services (`src/services/`)

| File | Action | Purpose & Exports |
|---|---|---|
| [src/services/reviews.js](../../src/services/reviews.js) | Added | `formatReview`, `recomputeProviderRating` (the only writer of `avg_rating`; `null` when there are no published reviews), `listReviews`, `createReview`, `updateReview`, `changeReviewStatus`. Every write recomputes the rating in the same transaction. |
| [src/services/portfolio.js](../../src/services/portfolio.js) | Added | `formatPortfolioItem`, `listPortfolio`, `createItem`, `updateItem`, `deleteItem`, `addImages`, `deleteImage`. Non-owners get 404. Uploaded files are removed when the DB write fails. |
| [src/services/contracts.js](../../src/services/contracts.js) | Modified | Contract details return the formatted `review`. An unpublished review is `null` for the provider. |
| [src/services/providers.js](../../src/services/providers.js) | Modified | `getProvider` also returns `portfolio` (first 3 items) and `portfolioCount`. |
| [src/services/posts.js](../../src/services/posts.js) | Modified | Uses the shared `saveFiles`. No behaviour change. |

### 6. Controllers, Routes & App Mounting

| File | Action | Purpose |
|---|---|---|
| [src/controllers/reviews.js](../../src/controllers/reviews.js) | Added | `createReview` (201), `listReviews`, `updateReview`, `changeReviewStatus`. |
| [src/controllers/providers.js](../../src/controllers/providers.js) | Modified | `createPortfolioItem` (201), `updatePortfolioItem`, `deletePortfolioItem` (204), `addPortfolioImages` (201), `deletePortfolioImage` (204), `listPortfolio`. |
| [src/routes/reviews.js](../../src/routes/reviews.js) | Added | `GET /`, `PATCH /:reviewId`, `PATCH /:reviewId/status`. |
| [src/routes/contracts.js](../../src/routes/contracts.js) | Modified | `POST /:contractId/review`. |
| [src/routes/providers.js](../../src/routes/providers.js) | Modified | `POST /me/portfolio`, `PATCH` and `DELETE /me/portfolio/:pid`, `POST /me/portfolio/:pid/images`, `DELETE /me/portfolio/:pid/images/:imageId`, `GET /:providerId/portfolio`. |
| [src/app.js](../../src/app.js) | Modified | Mounts `/api/v1/reviews`. |

### 7. OpenAPI / Swagger (`docs/yaml/`)

| File | Action | Purpose |
|---|---|---|
| [docs/yaml/reviews.yaml](../../docs/yaml/reviews.yaml) | Added | Tag **Reviews**, 4 operations, and the review schemas. |
| [docs/yaml/providers.yaml](../../docs/yaml/providers.yaml) | Modified | 6 portfolio operations and their schemas. The provider profile gains `portfolio` and `portfolioCount`. |
| [docs/yaml/contracts.yaml](../../docs/yaml/contracts.yaml) | Modified | `review` uses the `Review` schema; `canReview` is described. |

### 8. Tests (`tests/`)

| File | Scope | What it verifies |
|---|---|---|
| `reviewValidator`, `reviewsPolicy`, `reviewsService`, `reviewsRoutes` | Unit (added) | Rating rules and messages, visibility and permission matrix, rating recompute inside the transaction, 403 / 404 / 409 cases, route guards. |
| `portfolioPolicy`, `portfolioService` | Unit (added) | Ownership, completed-contract and one-per-contract rules, the 10-image limit, storage cleanup on failure. |
| `providersRoutes`, `providersService`, `providerValidator`, `contractsPolicy`, `contractsService`, `postsService`, `storage`, `swagger` | Unit (modified) | Portfolio routes and schemas, profile preview, `canReview`, hidden reviews in contract details, `saveFiles`, the 10 new operations. |
| [tests/integration/trust.integration.test.js](../../tests/integration/trust.integration.test.js) | Integration (added) | Plan §10 steps 1–6 through the real HTTP API, checking DB rows and stored objects. |

---

## Notes & Deviations from the Plan

- **`GET /reviews?providerId=me`** is accepted as well as a UUID, because the main plan's screen map (§12) uses it.
- **`reviewRepo.findByContract`** was not added. `contractRepo.findDetails` already loads the review, so a second query would be redundant.
- **`reason` on `PATCH /reviews/:reviewId/status`** is optional and only written to the server log. There is no column for it, and the plan sends no notification.
- **Portfolio items may have no images**, both at creation and after removing the last one.
- **Known limitation:** if two reviews of the same provider are saved at the same instant, each transaction averages without seeing the other, so `avg_rating` can be stale until that provider's next review change.
