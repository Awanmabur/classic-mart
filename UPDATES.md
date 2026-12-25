## Unreleased: effortless buying and Classic Assistant

- Guests can buy without an account. Checkout asks for name, phone, email and address only; signed-in customers keep the full verified flow. Guest orders are rate-limited, bound to the buyer's browser session, trackable by email code, and their stock reservations record `actorType: 'guest'`.
- Checkout accepts local phone numbers (for example `0772 123 456`) for the selected market.
- Guests may tick "Remember my details on this device"; nothing is stored unless they do.
- Classic Assistant replaces the voice-only guide: a welcome with language buttons on first visit, voice and typed conversation in English, Kiswahili, Luganda, Ikinyarwanda, French and Arabic, product search with budgets, numbered results, open, add to cart, buy now, cheaper and more results, read aloud, scroll, back and language switching.
- Voice checkout fills the form, reads back the total and places the order only after a spoken yes.
- Voice seller signup fills name, email and phone and always asks the seller to type the password; sellers can describe a product in one sentence to draft a listing.
- Common commands are understood without an AI provider. When one is configured, it handles other languages and phrasing within the existing AI budget and quota, and may only choose from a fixed list of intents; all links come from the server.
- Buy now on every product card (home, catalogue and search): one tap adds the item and opens checkout.
- "Ask someone to pay": the cart makes a 7-day link (only its keyed hash is stored) to send on WhatsApp or any app. The payer opens it with no account, sees the items, taps Pay and gets checkout prefilled with the requester's delivery details if they chose to share them. The public page never shows the phone or address.
- Orders on the tracking page can be saved to WhatsApp or raised with support on WhatsApp in one tap.
- Smart address: a nearest-landmark box, "Share my location" (a map pin with its accuracy for the rider), and a landmark alone is enough when there is no street name. The landmark and pin travel in the order's delivery note. The Permissions-Policy now allows geolocation for this origin only.
- Guests can follow a product's price or restock by email. The address is stored encrypted, every email has a stop link, one email per alert, and alerts expire after 90 days. Signed-in customers keep their account alerts. The voice assistant sets alerts too.
- Easy view (the Aa button): bigger text, high contrast, read aloud on tap and data saver, kept on this device. Data saver switches on by itself on 2G or Save-Data connections. Voice commands such as "bigger text" and "high contrast" work in every assistant language.
- Weak connections: an offline banner, cart adds made offline are kept and sent when the connection returns, and signed-out pages already opened (home, catalogue, categories, products) open offline from a separate page cache.
- The assistant's send button is no longer a submit button, so pages keep a single `button[type="submit"]`.

## v2.13.64

- Rebuilt Dashboard #8 (Moderator) on top of the verified v2.13.63 Finance checkpoint.
- Added all 8 approved Moderator pages with server-side role routing and no manual workspace selector.
- Bound Moderator queues to real country-scoped product, review, seller-verification, trust-case, risk-signal, QA and audit data.
- Added immutable audit evidence for review moderation, trust-case enforcement and risk-signal review across Moderator and legacy Support trust workflows.
- Enforced independent-review four-eyes protection for appealed trust cases.
- Preserved Customer, Seller, Promoter, Business Buyer, Support, Warehouse/Logistics and Finance dashboards unchanged.

## v2.13.58

- Rebuilt Dashboard #2 (Seller) independently after the v2.13.57 Customer checkpoint.
- Preserved all 17 approved Seller pages with no manual role/workspace selector.
- Bound Seller pages to real store-scoped catalogue, inventory, orders, fulfilment, returns, customers, growth, finance, reviews, messages and subscription data.
- Added a dependency-free least-privilege Seller dashboard data plan so unauthorized staff roles do not query sensitive collections.
- Reused the live SellerPromotion voucher engine for Seller Coupons and existing payout/finance services for money workflows.
- Fixed Seller return-state values and safe dashboard-return behavior for dashboard-originated mutations.
- Kept the v2.13.57 Customer dashboard unchanged; all other role dashboards remain pending their own checkpoint.

## v2.13.51

- Centralized the customer-facing marketplace header and footer into shared EJS partials.
- Aligned Classic AI and the installable-app page with the same storefront shell.
- Changed direct sign-in fallback from `/dashboard` to `/` while retaining safe protected-route return navigation.
- Added v2.13.51 regression coverage for shell reuse, Classic AI layout, request-path locals and login return behavior.
- Kept v2.13.50 performance, cache, database and media hardening cumulative and unchanged.

## v2.13.50

- Re-aligned Classic AI public and operations UI with the main Classic Mart design system.
- Reduced oversized product imagery across Trending, catalogue, related, recommendation and wishlist cards.
- Hid the native Shop by Category scrollbar without removing swipe/arrow navigation.
- Replaced dead footer social symbols with optional validated HTTPS social links configured through environment variables.
- Parallelized homepage, authentication and post-login work; made dashboard data loading section-specific.
- Added short-lived feature/sponsored caches and stale-while-revalidate storefront/public-asset caching.
- Added compound indexes for dashboard queue access patterns.
- Made `npm run dev` stable and moved automatic restart behavior to `npm run dev:watch`.
- Prevented private/no-store catalogue media from entering the public service-worker cache.


## v2.13.49

- One explicit real Atlas database is now supported for initial catalogue import.
- Replaced starter-only seed naming with production-style initial catalogue identities.
- Added explicit one-time real-seed confirmation and kept Atlas/R2 fail-closed checks.
- Production launch checks accept the official initial catalogue while still blocking legacy demo/seed records.
# v2.13.47

- Added private Cloudflare R2 production media storage with SigV4 authentication and no new third-party SDK dependency.
- Routed product images, verification documents and operational evidence through object storage.
- Preserved application authorization for private documents and published-media cache policy.
- Updated visual search and image-quality analysis for R2-backed media.
- Added fail-closed R2 production configuration and `media:r2:check` readiness probe.
- Local development remains filesystem-backed.

# v2.13.42

- Fixed Mongoose 9 `PlatformGrant` seed validation (`next is not a function`) using throw-based middleware semantics.
- Confirmed no other callback-style model middleware remains.
- Rebuilt product-preview Buying details as exactly two cards: Delivery & payment, and Listing & seller.
- Preserves every cumulative v2.13.41 database, dependency, media, storefront, finance and release-hardening change.

# v2.13.41

# Classic Mart v2.13.41 — Upgrade index repair and dependency security

- Replaced the partial hand-maintained TTL-repair list with automatic discovery of every single-field TTL index declared by registered Mongoose models.
- When `collMod` cannot convert a legacy normal expiry index, `db:setup` now drops only the safe legacy single-field index and immediately recreates the required TTL index before continuing.
- Index creation now runs model-by-model and reports the exact model on failure; seed errors use Pino `err` serialization so stack/message/code are retained instead of logging `{}`.
- Upgraded `sharp` to 0.35.4 and pinned transitive `qs` to 6.16.0.
- Preserves the v2.13.40 3–5 image, optional product-video, richer product-preview, real review-distribution and stale-local-cache fixes.

# v2.13.40

# Classic Mart v2.13.40 — Runtime, media and product-detail hardening

- Fixed `SupportTicketPresence.expiresAt` duplicate plain/TTL index declaration and added safe TTL index reconciliation during `db:setup`, resolving MongoDB `IndexOptionsConflict` code 85 without deleting marketplace data.
- Reworked the PWA service worker to network-first freshness for CSS/JS/assets/catalogue media, disabled service-worker script caching during registration, and reduced mutable public-media cache TTL so removed UI and reseeded images do not require Ctrl+F5.
- Added a real `/favicon.ico` asset.
- Enforced 3–5 product images for seller submission, with a hard maximum of five active images.
- Expanded each of the 12 development reference products to three distinct product photographs (36 seed images total), while retaining secure HTTPS/host/content-type/size/atomic-write validation and offline fallback.
- Added one optional product video URL per product, restricted to HTTPS YouTube/Vimeo links.
- Enriched the product preview with rating/review/sold context near the title, promoter earning, listing date, optional video, barcode, complete seller-provided attributes, explicit delivery/return/warranty information, and clearer specifications.
- Preserved existing marketplace data during upgrade; seed remains idempotent.

# v2.13.38

- Every storefront product now receives the dynamic country promoter commission rate (default 3%).
- `Prom 3%` is rendered at the bottom-right of every homepage product image and follows approved country settings instead of static card text.
- Marketplace promoter commission is real accounting logic, with self-store exclusion and attribution-time rate snapshots.
- Cards keep only the live price; compare-at pricing remains preview/detail-only; review metadata stays beside the current price.
- Top Brands now wraps the full live brand set.
- Added a root-level upgrade overlay package to prevent nested-folder upgrades from leaving the running project unchanged.

# v2.13.37

- Product-card compare-at prices removed; preview/detail remains authoritative for struck-through old prices.
- Ratings/reviews moved beside current price.
- Top Brands now derives from full published-country brand counts and live initial data.

# v2.13.36

- Repaired public catalogue runtime crash (`sellerPage is not defined`).
- Restored homepage/products/categories/search catalogue loading.
- Added non-destructive Super Admin password recovery and session revocation.
- Fresh development bootstrap now generates/prints a strong one-time Super Admin password; production requires an explicit strong password.
- Added permanent storefront/admin-recovery regression contracts.

# Classic Mart updates

## 2026-09-08 — v2.13.8 maintenance progression and AI worker hardening

- Added persistent full-history scan progression for product alerts and stale embedding discovery.
- Prevented meaningless in-stock restock alerts and cursor-paginated alert history.
- Made embedding freshness source/country/current-model aware.
- Added reclaimable AI worker leases and explicit exhausted-claim failure handling.
- Made setup create indexes for every exported model after TTL reconciliation.
- Moved 90-day demand-forecast aggregation into MongoDB.

- 2026-08-02: Fixed `verify:local` browser-authoritative persistence failure by replacing visual-search `sessionStorage` transfer with one-time server-session transfer.
## v2.13.5 — Mobile variant authority and Stage 11 integration repair

- Corrected the real MongoDB Stage 11 audit to compare mobile cart price, stock and SKU with the exact selected published variant.
- Kept product-level stock as the aggregate across active variants and now verifies that invariant separately.
- Added regression protection against comparing variant cart availability with aggregate product stock.
- Preserved all v2.13.4 preview, cart, checkout and platform interaction fixes.

# Classic Mart updates
## 2026-08-02 — v2.13.5 product preview and commerce functionality repair

- Product preview now recalculates total price as quantity changes.
- Variant selection updates price, compare-at price, discount, stock, SKU, option label and WhatsApp context.
- Add to Cart and Buy Now persist the selected variant and quantity before reporting success or navigating.
- Browser cart lines now use variant IDs so multiple variants of one product remain separate.
- Final cart-item removal and cart clearing now render the empty state correctly.
- Server cart additions reject insufficient stock instead of silently clamping quantity.
- Catalogue and wishlist cart mutations now await persistence; wishlist bulk add is sequential.
- Added `functionality:audit`, commerce regression tests and real MongoDB multi-variant integration assertions.


## 2026-08-02 — v2.13.3 profile route contract correction

- Corrected the public-page test matrix to treat `/promoters/profile` as a permanent alias instead of a direct page.
- Preserved seller slugs and promoter IDs across query-based and legacy `.html` profile links.
- Added direct dynamic profile route coverage and dependency-free regression tests.
- Preserved the v2.13.2 MongoDB-backed frontend data/functionality implementation.

## 2026-07-31 — v2.13.1 role-dashboard and workflow QA

- Added the missing shared responsive styling for operational workspaces and seller fulfilment tables/actions.
- Added shared locale-aware money rendering across major finance/business/promoter views.
- Restricted seller campaign products to published products owned by the verified store and replaced raw product-ID entry with database-backed selection.
- Replaced normal Business Buyer raw product/store ID entry with eligible MongoDB-backed product and seller choices.
- Added regression coverage for operational responsive layout and the seller/business workflow boundaries.
- Preserved the fully verified Stage 1–12 backend and v2.13.0 PWA/location/category QA fixes.

## v2.13.0 — post-verification storefront/PWA QA

- Fixed PWA install surfaces, delivery-location deep links and database-driven homepage category controls.
- Added final UI/PWA regression coverage and release-gate assertions.
- Preserves the fully verified v2.12.12 Stage 1–12 backend baseline.

## v2.12.12 — Stage 10 evaluation and Stage 11 webhook audit fixes

- Fixed provider-disabled AI evaluation run validation by recording truthful local evaluation provenance.
- Fixed webhook test API numeric queued-count handling.
- Added Stage 10/11/12 checkpoints to the real integration audit.
- Added regression tests for both issues.

## v2.12.11 — deterministic fresh local MongoDB configuration

- Fixed the shared `.env` parser so blank values such as `MONGO_URI=` and `AUDIT_MONGO_URI=` cannot consume the following line.
- Added explicit `MONGO_MODE=local|external`; local is the default and external development MongoDB requires opt-in.
- Local mode ignores inherited/system-level MongoDB URI values and prefers project `.env` database settings.
- Centralized MongoDB resolution across app config, verification, integration audit, backup drill and local stop/reset tooling.
- Added isolated integration-audit test override so ordinary tests cannot accidentally connect to an inherited MongoDB URI.
- Added regression coverage for blank env values, inherited Windows variables, test isolation and external opt-in.

## v2.12.10 — full verification hardening

- Fixed Mongoose-subdocument budget cancellation math and added behavioral regression coverage.
- Added import/export integrity checking to the release gate.
- Removed IDS/IPS database-buffering delays when the security database is unavailable while retaining critical fail-safe blocking.
- Strengthened integration assertions for exact business-budget commitment lifecycle.
- Removed the unused external CDN preconnect and re-ran cumulative static/security/hygiene checks.

## v2.12.7 — settlement invariant and release-check correction

- Fixed the verified-payment service import for the shared `sellerSettlementBreakdown` helper introduced by the COD reconciliation hardening.
- Replaced the obsolete release-check assertion that searched for direct `sellerOrder.discountMinor` usage with checks for the shared discount-aware settlement invariant.
- Strengthened Stage 5 and seller-growth regression tests so both verified provider payments and COD must import and use the same settlement calculation.
- Preserves the v2.12.6 transactional COD reconciliation and diagnostic reconciliation-run behavior.

## v2.12.6 — COD reconciliation release-gate correction

- Reworked COD reconciliation to reload shipment, order and payment intent inside one MongoDB transaction.
- Unified card/mobile and COD seller settlement math through `sellerSettlementBreakdown`, including seller-funded discounts and platform fees.
- Added payment amount/currency consistency checks before COD ledger posting.
- Batch reconciliation now preserves a safe failure code and reconciliation-run ID for diagnosis.
- Added regression coverage for transactional COD reconciliation and shared settlement accounting.

# v2.11.1

- Migrated all 53 server-rendered views from `.html` filenames to native `.ejs` templates.
- Express now uses `view engine = ejs`; route handlers render extensionless view names.
- Converted live navigation from `.html` filenames to clean Express routes while preserving 301 legacy redirects for old bookmarks.
- Made bundled CSS/JS/icon paths root-relative so nested routes cannot break assets.
- Added the missing Developer Portal / Connected Apps role-workspace stylesheet and fixed the stale `/style.css` reference in Ask Classic.
- Removed customer-facing Stage 9/10/11 implementation labels and replaced obsolete planned-app messaging with the live installable PWA.
- Added a view-system regression suite covering template extensions, render targets, clean navigation and local asset existence.

# v2.11.0

- Stage 11 PWA/mobile/external API implementation.
- Fixed seeded storefront images with bundled local product assets and removed remote Unsplash runtime dependency.
- Added mobile token rotation/reuse revocation, push/deep links, scoped seller API clients, idempotency/concurrency controls, signed DNS-pinned webhooks, OpenAPI and Developer Portal.
- Added Stage 11 readiness and Stage 1–11 integration release gates.

# Classic Mart updates

## 2026-07-31 — v2.10.0 Stage 10 Classic AI + cross-section completion

- Added provider-neutral Classic AI gateway/model registry with environment-only secrets and four-eyes model-registry changes.
- Added versioned prompts, structured schemas, moderation, prompt-injection blocking, bounded/minimized context, quotas, daily cost budgets and detailed usage/failure telemetry.
- Added asynchronous seller product-draft/category/attribute/translation/image-quality jobs with mandatory seller confirmation.
- Added MongoDB embeddings, hybrid semantic search, similar products and recommendation explanations with country/stock/seller/moderation hard filters.
- Added Ask Classic, in-memory visual search and explicit server-revalidated AI cart drafts; disabled-provider mode uses honest grounded retrieval fallback.
- Added seller, support and promoter assistants with human/campaign approval boundaries; AI has no refund/payout/ledger/enforcement authority.
- Added persisted evaluations/feedback and seeded prompt-injection/hard-filter red-team cases plus Stage 10 observability.
- Closed previously tracked cross-section gaps: business organizations/team/budgets/approvals/quotes/POs/recurring procurement/statements and Seller Growth vouchers/bundles/quantity breaks/free shipping/sponsored disclosure/minimum/scheduled pricing/consent broadcasts.
- Seller-funded promotions are recomputed by checkout and preserved through seller settlement and return/refund calculations.
- Notification outbox now executes consent-approved campaigns/broadcasts; development log mode records a truthful non-delivery sink.
- Extended the real MongoDB audit and release checker through Stage 10.

## 2026-07-31 — v2.9.0 Stage 9 admin, CMS, analytics and growth

- Added Country/Super Admin attention centres with real country-scoped operational queues.
- Added four-eyes approval for country/payment/delivery settings, feature rollout, CMS publish/rollback, gift-card issuance, exports and impersonation.
- Added server-evaluated feature flags by country, role, schedule and deterministic rollout percentage.
- Added versioned/scheduled/reversible CMS connected to home/help/legal content.
- Added loyalty, referrals, encrypted gift cards and consent-aware scheduled campaigns.
- Added operational/finance/search/seller/promoter reporting, privacy exports, incidents and platform health.
- Added read-only, visible, audited, single-use/30-minute impersonation.
- Added optional second Super Admin reviewer bootstrap without any default reviewer credential.
- Extended the real MongoDB audit and release checker through Stage 9.

## 2026-07-31 — v2.8.13 managed local MongoDB lifecycle recovery

- Fixed the saved-local-URI restart bug: `db:local`, `verify:local` and `dev` now restart Classic Mart's `classicmart-rs` automatically when its saved local URI exists but the process is currently down.
- Preserves and reuses `.classic-mart/mongodb`; no database reset is performed during restart.
- Recognizes managed local URIs across `127.0.0.1`, `localhost` and IPv6 loopback by replica-set/database identity rather than a brittle prefix check.
- Recovers duplicate/stale `MONGO_URI=` lines left by earlier upgrades and rewrites `MONGO_URI` plus `CLASSIC_MART_MONGO_PORT` as one canonical assignment each.
- External/Atlas MongoDB remains fail-closed when unreachable, and production still forbids automatic local MongoDB startup/installation.
- Added lifecycle unit/regression coverage so stop → later restart and duplicate-environment recovery cannot silently regress.

## 2026-07-31 — v2.8.7 self-bootstrapping local MongoDB

- Removed the remaining requirement to manually provide `MONGO_URI` for local Windows development.
- Added `npm run db:local`, which finds/installs MongoDB Community Server when necessary, runs an isolated `classicmart-rs` replica set on port 27018, persists data under `.classic-mart/`, and writes only the generated local `MONGO_URI` to `.env`.
- `npm run dev`, `db:setup`, and `verify:local` now ensure local transaction-capable MongoDB automatically.
- Added `npm run db:local:stop`; data is preserved.
- Production remains explicit and fail-closed: no automatic database installation/bootstrap when `NODE_ENV=production`.

## 2026-07-31 — v2.8.6 Docker-independent infrastructure

- Removed Docker/Compose from the required development, seed, test and release workflow.
- MongoDB is now configured only through explicit `MONGO_URI`; no implicit localhost fallback remains.
- Added `npm run db:verify`, which validates replica-set/mongos transaction support without changing database topology.
- `AUDIT_MONGO_URI` is optional; the Stage 1–8 integration audit safely derives `classic-mart-audit-test` from the application cluster when blank.
- Redis is optional; blank `REDIS_URL` uses MongoDB-backed sessions in development or production.
- Removed local MongoDB Compose/bootstrap files from the release package. The `Dockerfile` remains only for optional application container deployment.
- `npm run verify:local` is now the single Docker-free seed + Stage 1–8 release gate after `npm ci`.

Earlier Stage 1–10 fixes remain included. `docs/STAGE_1_8_AUDIT.md`, `docs/STAGE_9_GATE_MATRIX.md` and `docs/STAGE_10_GATE_MATRIX.md` preserve the cumulative verification record; `RELEASE_NOTES_v2.13.5.md` is the current release record; prior release history is consolidated in this file.

## v2.8.13 storefront visibility repair
- Fixed an undeclared browser `state` object that prevented the homepage catalogue sections from rendering.
- The homepage now receives a MongoDB-backed initial catalogue payload in the first server response and refreshes it from the storefront API.
- Added a storefront runtime regression test so the blank-page bug is caught by the release suite.


## v2.12.4

- Fixed the Windows path-separator false positive in `security:check`.
- Added cross-platform regression coverage for the security checker self-exclusion.
- Kept `eval()` and `new Function()` blocked everywhere except the scanner source that necessarily contains the detector expressions.
- Updated package, SIEM/CEF and SBOM release identifiers.

## v2.12.3

- Corrected release packaging so `.env.example` is included in the distributed ZIP.
- Updated package/SIEM/SBOM release identifiers.
- Preserved v2.12.2 TTL migration and all Stage 12 hardening.

## 2026-08-03 — v2.13.6 approved UI preservation hotfix

- Product cards now expose live promoter campaign percentages from MongoDB campaign `commissionBps`; no client-side 3% constant or static commission calculation remains.
- Promoter and category badges keep their approved bottom-right and bottom-left phone positions.
- Dynamic Top Brands rendering preserves the approved wordmark treatment and front-layer visibility.
- Phone section swipe arrows remain beside section actions instead of being replaced by controls below the rows.
- Image and voice search icons use distinct colours with transparent backgrounds and the existing search dimensions.
- Product preview retains variants, reviews, questions, alerts, cart and buy-now behaviour while using the approved labels and one quantity-adjusted price.
- Dashboard branding, header spacing and phone KPI composition were corrected without replacing live server data or permission checks.
- Added UI-preservation regression coverage and bumped the public cache to `classic-mart-public-v18`.

## v2.13.11 — Support operations hardening

- Added durable support queues with legacy production backfill and migration certification.
- Added queue/search/assignment/SLA filtering, transfer history, collision presence, reopen and transactional merge workflows.
- Added country-scoped saved replies and richer one-screen support context.

## v2.13.12 — Moderator operations hardening

- Added atomic moderator ownership and release for product and seller-verification queues.
- Added durable escalation state/history and queue filters for assignment, risk and second-review work.
- Restricted-category product approval now requires a different second reviewer before final approval.
- Added scoped server-owned reason templates plus independent, country-scoped moderation QA sampling.
- QA preserves original reviewer/decision/reason and prevents reviewers from quality-checking their own decisions.
- Production migration backfills submitted restricted-product risk/four-eyes state and certifies the invariant.

## v2.13.13 — Finance control-centre hardening

- Added immutable PaymentIntent country snapshots with production migration/certification for legacy payment attempts.
- Added country-safe payment/refund/payout/chargeback/provider-event/reconciliation filtering and preserved cursor filters.
- Added finance exception visibility for provider failures, UNKNOWN payouts, reconciliation failures, stale refunds, open chargebacks and pending COD.
- Added a Finance-native delivered-COD reconciliation queue using the existing transactional ledger reconciliation path.
- Added calculated ledger-account balances and a country-scoped, CSV-formula-safe ledger export with audit logging.


## v2.13.17 — Immutable B2B commercial documents

- Added immutable revisioned quotation, purchase-order, tax-invoice and delivery-note snapshots with SHA-256 integrity digests.
- Seller quotation revisions, PO issue, invoice issue and delivery-note issue now occur inside their authoritative commerce transactions.
- Added organization-authorized company document history and downloadable PDFs.
- Added legacy-safe document backfill/certification without fabricating historical quotation revisions.

## v2.13.18 — Seller return operations hardening

- Added immutable seller-return SLA and exact seller/platform financial-impact snapshots aligned with Finance refund allocation.
- Added seller return search/status/overdue filters with cursor pagination.
- Added return shipment, customer reason/resolution, warehouse inspection/disposition and privacy-controlled evidence context.
- Added production migration/certification for legacy seller-return operational snapshots.

## v2.13.19 — Seller finance scope and settlement control

- Active-store-safe seller Money workspace and strict store-level payout ownership.
- Legacy payout store-scope migration with ambiguity certification.
- Canonical seller-payable ledger statement, exact refund/order economics and payout reconciliation visibility.
- Audited streamed CSV settlement export.
- 22/22 cumulative hardening contracts and all offline source/security/frontend gates passing.


## v2.13.20 — Seller SKU profitability and inventory aging/replenishment

- Frozen historical SKU cost snapshots for new consumer/B2B orders; legacy missing cost is explicit `legacy_unknown`, never current-cost backfill.
- Refund allocations retain exact SKU/cost snapshot identity for profitability reconciliation.
- Added seller SKU contribution reporting with explicit legacy coverage and completed refund reversals.
- Seller stock queue is cursor-paginated with SKU/state/inactivity filters, replenishment status and clearly-labelled recorded operational age.
- 23/23 cumulative hardening contracts and all offline source/security/frontend gates passing before release packaging.

## v2.13.21 — corrected Seller operations and explicit seller shipments
- Supersedes v2.13.20 after independent review found a Seller inventory-aging JavaScript syntax error.
- Corrected the inventory aggregation syntax and re-ran cumulative source gates.
- Seller orders now expose and enforce explicit SellerShipment identity separate from the root customer delivery.
- Legacy seller-shipment links are migration-certified and never guessed when root shipment/parcel evidence is incomplete.

## v2.13.22 — Promoter lifecycle and reconciliation control

- Added explicit Estimated → Payable → Paid promoter lifecycle visibility and separated reversed/adjusted commission.
- Added blocked attribution/fraud-hold, pending appeal, submitted payout and UNKNOWN payout visibility.
- Added campaign-level conversion funnel reporting and exact commission reconciliation history.
- Added audited, streamed, spreadsheet-formula-safe promoter commission CSV export.
- Added release contracts protecting refund/chargeback reversal reasons and Promoter payout ambiguity handling.

## v2.13.23 — Real-browser and WCAG release gate

- Added deterministic Playwright + axe dependencies and lock entries.
- Added desktop/mobile Chromium critical-flow tests and WCAG A/AA accessibility checks.
- CI now seeds deterministic browser fixtures, installs Chromium, runs browser/a11y gates and preserves traces/screenshots/videos/reports on failure.
- Canonical `release:check` now includes the browser gate.
- Sanitized source releases must include the browser harness.
- Local source contracts/gates pass; actual browser execution remains mandatory in Node 24 CI before production GO.

## v2.13.24 — Browser/A11y + measurable DR gate
- Added a Node 24 Playwright/Chromium + axe WCAG release gate and ensured the sanitized source release contains its test harness.
- Added explicit production RPO/RTO/evidence-freshness policy, measured expiring recovery evidence and launch-check enforcement.
- Upgraded the logical restore drill to bounded streaming, index recreation/verification and protected structured evidence; logical restore cannot be represented as PITR proof.
- Expanded the DR runbook/checklist to require replacement-environment recovery of authoritative business/finance/queue state and required media/config/key scope.
- Offline gates: 34/34 contracts, 291 JS import/export, 327-file security, 60-view frontend/functionality PASS.
- Production remains NO-GO until real Node 24 Chromium/axe, Mongo/Redis, Docker, provider recovery and live Pesapal gates pass.

## v2.13.25 — Authoritative platform grants

- Migrated platform staff privilege from `User.role` authority to one expiring authoritative `PlatformGrant`.
- Added clean-install and production-upgrade grant provisioning/certification.
- Added grant lifetime and warehouse scopes to four-eyes staff provisioning.
- Enforced warehouse-scoped access in logistics operations.
- Updated Staff & Access to display authoritative grant state instead of legacy role mirrors.

## v2.13.26 — Durable W3C transaction tracing

- Added W3C `traceparent` + async-local trace/span context at HTTP boundaries.
- Persisted immutable trace correlation on orders, payment intents, provider events, ledger transactions, shipments and outbox events.
- Payment/provider calls reconnect to the originating order trace and Pesapal receives trace headers.
- Provider-event and notification workers restore persisted trace context across retries/restarts.
- Finance can search payment/provider queues by trace ID; ledger export includes `trace_id`; historical untraced records are labelled `legacy unavailable` rather than backfilled.
- Offline contracts increased to 46/46 passing before version packaging.

## v2.13.27 — Customer partial fulfilment/refund visibility

- Customer tracking now shows independent lifecycle dimensions instead of legacy order status alone.
- Added per-line delivered/returned/refunded quantity progress.
- Added explicit SellerShipment/parcel progress for multi-seller orders while retaining the root consolidated delivery.
- Added immutable financial-document history links for receipts/credit notes/other issued order documents.
- Customer dashboard order history now renders payment/fulfilment/refund state with existing cursor pagination.

## v2.13.28
- Closed remaining silent fixed-limit history gaps in Staff & Access and the B2B document register.
- Added independent cursor pagination/totals for platform grants, staff invitations, commercial documents and financial documents.
- Replaced the first-200 support-transfer selector with server-side authorized-operator search.
- Added permanent regression/release-preflight contracts for operational-history pagination.

## v2.13.29 — Atomic refund counters and concurrency certification

- Added authoritative `PaymentIntent.refundReservedMinor` and `refundedMinor` counters.
- Refund reservation/completion/failure now atomically maintains captured-payment refund capacity.
- Added migration/backfill/certification for refund-counter drift.
- Expanded the Mongo concurrency audit to prove refund reserve/complete and warehouse claim races in addition to payment/shipment/return/recurring-procurement invariants.

## v2.13.30 — Shared operational UI and phone-first queues

- Centralized Admin, Business, Support, AI and Logistics operational presentation into reusable shared CSS rather than page-specific inline style blocks.
- Added an explicit shared operations UI enhancer that derives mobile labels from table headers.
- Operational tables now become readable phone cards instead of compressed/horizontally-scrolled desktop tables, including Seller and AI workspaces.
- Added permanent Stage 13 and release-preflight contracts protecting shared operational presentation and mobile queue behavior.

## v2.13.31 — Browser accessibility behavior gate

- Expanded browser accessibility beyond axe to 400%-equivalent reflow, reduced motion, visible keyboard focus and WCAG 2.2 minimum mobile target sizes.
- Added authenticated mobile operational-table verification for labelled card rendering and no page-level horizontal overflow.
- Added final-cascade reduced-motion overrides to the shared/public/operational stylesheet layers.

## v2.13.32 — Transactional administrative decisions

- Moved product-moderation and seller-verification audit evidence inside their authoritative Mongo transactions.
- Transactional audit failure now aborts high-risk decisions instead of silently leaving unaudited state.
- Made high-risk ApprovalRequest application one-time and atomic by rechecking `requested` inside the transaction and committing target mutation + `applied` state together.
- Made PlatformGrant/User compatibility writes session-aware for staff-access approval.
- Kept export-file generation post-commit because filesystem side effects are not transactionally rollbackable with MongoDB.
- Added permanent Stage 13 and release-preflight contracts for these invariants.

## v2.13.33 — Container assurance and staged promotion

- Embedded exact Git commit identity into production container builds and exposed non-secret runtime build/version health metadata.
- Added HIGH/CRITICAL Trivy container vulnerability gating.
- Added GitHub/Sigstore provenance + SBOM attestation for sanitized release ZIPs when repository permissions support it.
- Added exact-SHA deployment smoke and protected staging → canary → production promotion workflow.
- Promotion requires a successful CI run for the exact commit and rejects a runtime that serves another build SHA.
- Added permanent release-pipeline contracts and release-preflight enforcement.


## v2.13.39 — Storefront polish and real development seed photos

- Reviews are larger and aligned opposite the live price across card variants.
- Promoter badges now show the dynamic commission money amount instead of a percentage.
- Top Brands no longer drops approved brands that currently have zero published products.
- Daily Deals countdown is live and the section only renders genuine discounts.
- Footer typography and related-product cards are cleaned up for readability.
- Local development seed media can safely download validated Pexels reference photos and falls back offline without breaking `db:setup`.

## v2.13.43

Storefront media fitting, expanded category taxonomy with original-ten More/Less disclosure, permanent mobile search, hidden phone nav strip, larger footer socials, and scroll-hiding capsule bottom navigation.

## v2.13.44

- Made the center mobile bottom-nav item a unique elevated **Sell** / seller-signup action with a plus icon.
- Balanced the mobile search-to-hero spacing to 7px, matching the hero-to-next-section rhythm.
- Kept the homepage category **More** control visible even before extra categories finish loading.
- Preserved the original ten visible categories and More/Less expansion for the remaining taxonomy.
- Advanced the public service-worker cache to `classic-mart-public-v22`.

## v2.13.45
- Restored the Shop by Category right arrow on phone and desktop.
- Category cards remain in one horizontal carousel; More adds all extra categories into the same swappable row and Less restores the original ten.
- Public cache namespace advanced to v23.

## v2.13.46
- Production launch cleanup: all-category carousel, production-only bootstrap/data gate, clean allowlist artifact, Render Blueprint, supervised web+worker launch, durable-storage guard, live-provider fail-closed configuration, and self-contained ClamAV scanning.

### v2.13.46 final production dependency cleanup
- Removed development-only dependency declarations from the generated production launch package while preserving them in the engineering source/release.
- Kept Docker runtime installation on `npm ci --omit=dev` and synchronized staged lockfile root metadata.

## v2.13.48 external-first final consolidation

- Development no longer auto-starts/reconfigures local MongoDB.
- Added guarded Atlas + R2 starter catalogue setup and clean-app packaging.

## v2.13.56 — Production dashboard integration

- Replaced the temporary dashboard bridge/selector with one server-authoritative production dashboard covering all 123 approved pages.
- Bound dashboard data and actions to real Classic Mart models/services and added missing persistence for addresses, notifications, conversations, coupons and subscriptions.
- Merged Finance, Promoter, Support, Warehouse, Seller, Business and Customer capabilities into the approved dashboard design while retaining specialist audited workflow endpoints underneath.
- Removed legacy/versioned dashboard runtime names, duplicate role-home dashboard implementations and browser-controlled workspace switching.

## v2.13.59 — Promoter dashboard checkpoint
- Rebuilt the 15-page Promoter dashboard from the approved uploaded design after the Customer and Seller checkpoints.
- Connected real campaign applications, tracking links, attribution analytics, commission lifecycle, payouts, referrals, seller relationships, messages, and promoter verification/profile data.
- Added safe Promoter payout account/request actions through the existing payment service, including method-specific destination validation and per-form idempotency keys.
- Promoter accounts now resolve from `/dashboard` to `/promoter` server-side; no manual role/workspace selector exists.
- Other role dashboards remain intentionally disabled until their own sequential rebuild checkpoint.


## v2.13.60 — Business Buyer dashboard checkpoint
- Rebuilt the 6-page Business Buyer dashboard from the approved uploaded design after the Customer, Seller, and Promoter checkpoints.
- Connected the real organization-scoped procurement engine: memberships, budgets, requests, approvals, quotes, purchase orders, invoices, templates, immutable documents, catalogue SKU search, payments, statements, and audit history.
- Business accounts now resolve from `/dashboard` to `/business` server-side; no manual role/workspace selector exists.
- Preserved owner/admin/buyer/approver/viewer least-privilege controls and server-validated organization switching.
- Removed the old Business workspace dashboard; Support and later role dashboards remain intentionally disabled until their sequential rebuild checkpoints.


## v2.13.61 — Support dashboard checkpoint
- Rebuilt the 9-page Support dashboard from the approved uploaded design after the Customer, Seller, Promoter, and Business Buyer checkpoints.
- Connected real country-scoped ticket queues, SLA/ownership filters, customer/order lookup, returns, disputes, review issues, CSAT/service reports, macros, and Support settings.
- Support accounts now resolve from `/dashboard` to `/operations/support` server-side; no manual role/workspace selector exists.
- Kept Trust moderation behind independent Trust/catalogue permissions and made customer lookup search-triggered to minimize unnecessary PII exposure.
- Removed the old Support workspace dashboard; Warehouse/Logistics and later role dashboards remain intentionally disabled until their sequential rebuild checkpoints.

## v2.13.74 — Exact Final 19 Customer dashboard restoration

- Rebuilt the Customer dashboard presentation from the approved Final 19 structure instead of the reconstructed v2.13.72 shell.
- Restored the full icon sprite, Customer Dashboard pill, approved header/sidebar hierarchy, overview composition and all 13 Customer page composition contracts while retaining real backend data/actions.
- Added exact-reference regressions for structure and mobile/profile behavior; no Seller or later-role dashboard was introduced.


### Fixes before Phase 3
- Wishlist and Compare work without an account. Guest lists are kept in the visit and move into the account at sign-in.
- Cart page "You may also like" uses the same product card as the home page, never suggests what is already in the cart, and has Buy now.
- Add to cart and Buy now sit side by side on home product cards.
- The voice assistant, Easy view (Aa) and back-to-top float above the product preview and every other dialog.
- Back to top shows on phones (it was hidden behind the voice button) and now exists on every page.
- Photo search always ends with results or a clear message, including when the upload scanner is busy.

### Phase 3: coaching, help and referrals
- Shop coach for sellers: say "how is my shop" or "give me tips". Classic reads orders to prepare, items running low (with how fast they sell), prices far above or below similar items, and listings missing photos or descriptions. It offers today's tips once a day on the seller overview.
- Help for stuck shoppers: when a form keeps failing, errors repeat, someone pauses at checkout with items in the cart, or a search finds nothing, Classic offers help once per page. "No thanks" quiets it for the visit.
- Simple referrals: the rewards page has a share link and a WhatsApp button. The link remembers the code, so friends never type it at signup. Both people earn points after the friend's first paid order. Say "invite a friend" to get there.

### Polish before Phase 4
- Order summary and "Your items" rows are rounded cards.
- Saving to the wishlist flies the product picture to the heart, like adding to the cart, and the heart stays filled after a reload.
- Pop-up messages are new: a bigger card at the top with a check or warning, green or red, with a countdown bar. They leave after 2.5 seconds (4 for problems), or with one tap.
- The voice and Aa buttons have a deeper shadow and a soft breathing halo so they clearly float above the page.

### Phase 4, batch 1: buy again and snap to sell
- Buy again: every order on My Orders has a "Buy again" button that puts its items back in the cart (only what is still on sale; when fewer are left, one is added; anything skipped is named). Signed-in shoppers see a "Buy Again" row on the home page with "Order my last order again". Saying "buy it again" or "reorder" to Classic does the same.
- Restock reminders: the "Buy again" panel on My Orders lists things bought before, how often, and suggests a reminder interval from real purchase gaps. A reminder (every week, 2 weeks, month or 2 months) sends an in-app notification, a phone alert and an email, follows the "Order updates" preference, and pauses itself when the item is no longer sold. Reminders are included in privacy export and deletion.
- Snap to sell: on Add product a seller takes or picks one photo. Classic matches it against this market's catalogue and fills in the name, category, price (the middle of similar items, with their range), description, tags, variant and SKU. It never overwrites what the seller typed. After saving, the same photo is ready in the image upload. A configured vision model only improves the suggested name; nothing else needs an outside service.
- Photo matching (used by shopper photo search and Snap to sell) now compares shape after trimming plain borders and colour, so the same item is found even when framed or lit differently.

### Phase 4, batch 2: the site in local languages, and install as an app with phone alerts
- The whole storefront can be read in Kiswahili, Luganda, French or Arabic (Arabic right to left). Pick it under the flag in the header or in the Aa panel; the voice assistant switches with it, and a browser set to one of these languages starts in it. The choice is kept on the device.
- The words live in one plain file, `src/i18n/site-strings.txt` (English | Kiswahili | Luganda | Français | العربية per row), served as a small cached script per language. A test checks every row has all five columns and the same `{placeholders}`. Product names, seller text and anything people type are never changed. Luganda rows need a native speaker's review.
- Install as an app: returning shoppers (and anyone who just ordered) get a one-time "Put Classic Mart on your home screen" card; iPhone users get the Share, then Add to Home Screen steps. "Not now" is remembered for two weeks.
- Phone alerts, with or without an account: one tap on the order tracking page, the Notifications page or the price alert box. Alerts say when an order is packed, picked up, on the way, delivered, could not be delivered or moved, plus price drops, restocks and buy-again reminders. They arrive in the language the phone chose.
- Alerts are sent straight to the browser's own push service (standard Web Push, encrypted per device). No outside account or setup is needed: the server makes its own signing key on first use and stores it encrypted. Optional: set `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` and `WEB_PUSH_SUBJECT` to pin the key.
- Account alerts follow the shopper's notification settings; a phone that follows one order still gets that order's updates. Phones the browser dropped stop being used, retries never send the same alert twice, and phone devices are included in privacy export and removed on account deletion.

### Phase 4, batch 3: live delivery tracking, buy together, and pay in parts
- Live delivery tracking: while a parcel is picked up or on the way, the rider's delivery page has "Share live location" (it sends at most every 15 seconds or after 60 m of movement and stops by itself at delivery). The buyer's tracking page shows the rider's first name, transport, a one-tap "Call" button, a small map with the rider and the buyer's pin, "About N min away", and "Open in Maps". It refreshes every 20 seconds. Locations are kept 30 minutes at most and are deleted as soon as the parcel leaves the road.
- After delivery, the buyer sees the delivery photo the rider saved as proof (signatures and failed-attempt evidence stay private).
- Buy together: on Promotions a seller sets a group price for a product, how many people are needed (2 to 20) and how long a group stays open (24, 48 or 72 hours). The price must be below the current price and not below the minimum selling price. On the product, shoppers see the group price, open groups to join ("Join Amina's group · 1 spot left"), or start one with just a first name: no account and no payment to join. The group page has WhatsApp sharing, a countdown and who joined.
- When a group fills, each member gets one item at the group price for 48 hours: a private one-time code goes into their cart with one tap, and checkout is normal. Members are told in the app and on their phone. Groups that do not fill simply close. Ending a group price closes its open groups; full groups keep their price. A guest who joins and then signs in keeps their place.
- Pay in parts: on items of at least UGX 30,000 (or 1,000 in two-decimal currencies) a signed-in shopper pays a quarter today and the rest in 2, 4, 6 or 8 weekly parts (card or mobile money). Every part goes into their own Classic Wallet, marked for that item, so nothing is lent and nothing is lost. A reminder comes the day before each part; "Pay all that is left" finishes early. When it is all paid, "Choose delivery" puts the item in the cart and checkout pays with the wallet.
- Pay in parts does not hold stock or fix the price: if the price goes up before the end, the plan page says how much to add; if it goes down, the extra stays in the wallet. A shopper can stop a plan any time; what they paid stays in their wallet to spend on anything. Up to 3 plans at a time; plans whose first payment never arrives close after 3 days. Plans are listed at /pay-in-parts and linked from the wallet page.
- All the new screens, messages and phone alerts are translated into Kiswahili, Luganda, French and Arabic.

### Phase 5, idea 1: fair group buys
- Each place in a group now belongs to a phone number, so one person with several browsers can no longer fill a group alone. A number can hold one place in a group, and be in only one open group for a product at a time.
- Guests prove the number with a 6-digit text code (it lasts 10 minutes and works only in the browser that asked for it; five wrong tries use it up). Signed-in shoppers whose number is already confirmed skip the code.
- Text messages cost money, so each number gets at most 3 codes an hour, each browser 6, with a short wait before asking again, plus a limit per address. Only keyed hashes of the number and the code are kept, and code records disappear after a day.
- Codes go out through the SMS service already used for sign-in (`SMS_MODE=yoola` with `YOOLA_API_KEY`). While SMS is switched off, guests are asked to sign in and each account holds one place.
- The seller's Group Price form says so, and every new message is translated into Kiswahili, Luganda, French and Arabic.
- Fixed: a member's group price code could come out shorter than ten characters now and then. Codes are now always "GB" and ten letters or digits that are hard to mix up.

### Phase 5, idea 2: send a gift
- At checkout, "Send this as a gift" turns the name and phone into the receiver's and adds "From" and an optional message. The giver picks the receiver's town (it sets the delivery fee) and pays: card, mobile money or Classic Wallet. Cash on delivery and pickup are not offered for gifts. The receipt goes to the giver's email.
- The giver's order page shows "A gift for Mama" with "Send on WhatsApp" and "Copy link". The receiver opens the private link with no account, sees who it is from, the message and what is coming, and never a price.
- The receiver gives the address or just a landmark, can share a map pin, picks the best day and time (morning, afternoon, evening or any time), and can add another number for the rider, a note, and a size or colour wish. They can change it until the parcel leaves the seller.
- Their answers go into the order's address and delivery note, which sellers and riders already read ("Gift for Mama Akello. Do not show prices · Best time: …"). A size or colour wish is passed to the seller in words; nothing is swapped automatically, because the item is already paid for and its stock committed.
- The giver is told when the receiver answers (in the app and on a phone that follows the order), and is reminded once after a day if they have not. Gifts sent are included in the privacy export; after account deletion the gift keeps its delivery details for the order record but loses the giver's name and message.
- All new screens and messages are translated into Kiswahili, Luganda, French and Arabic.


### Phase 5, idea 3: search that understands people
- Prices typed the way people say them become a price range in the shopper's own currency: "shoes under 50k", "phones 50,000/= to 80,000/=", "between 20k and 50k", "over 1m", "chini ya elfu 50", "laki 2", "wansi wa emitwalo 5", "moins de 20 000" and "أقل من 5000". The range is checked against the price shown on the card.
- "Cheap", "bei nafuu", "pas cher" and "رخيص" put the lowest prices first. If nothing is in the range, the same search is shown with the lowest prices first and the page says so, instead of an empty page.
- About 230 everyday words in Kiswahili, Luganda, Kinyarwanda, French and Arabic (twice as many as before) now map to the English words sellers use (soap, salt, milk, bed, mattress, charger, trousers, glasses and more), including a few phrases such as "fer à repasser". A local word with one letter wrong ("viatuu") is still understood.
- Spelling mistakes are fixed against words that really appear in product names, tags, categories and brands ("samsnug" finds Samsung, "sneekers" finds sneakers, "smart phone" finds smartphone). Short words and model numbers are never changed.
- Above the results a small line says how the search was read ("“viatu” means shoes", "Prices up to USh 50,000", "Showing results for “samsung”") with "Search for … instead" and "Show all prices" buttons. Every sentence is translated.
- Fixed: on the search page, results found by meaning or by a corrected word were being hidden again because the page re-checked the typed words. The search page now shows what the server found.
- The voice assistant and the AI search use the same understanding, and nothing here needs an AI provider. A new price index on product variants keeps price searches fast.

### Phase 5, idea 4: seller share cards
- A published product's page in the seller workspace now has a "Share card": a picture with the product photo, name, price (and the old price with the saving when there is one), the shop name and a scan code that opens the product page. Buyers scan it and order without an account.
- Two sizes: "Status and TikTok" (1080 x 1920) and "Facebook post" (1080 x 1080). On a phone, "Share picture" opens the phone's own share sheet, so the seller can pick WhatsApp Status, TikTok, Facebook or any other app. On a computer the picture downloads instead. "Copy caption" copies the name, price, shop and link to paste under the post.
- The card always shows what shoppers see on the public product page; a product that is not on sale gets no card. The price never gets cut off: it shrinks to fit. The scan code is made by Classic Mart for the store's own published products only.
- After publishing, the confirmation now points to the share card. All new words, on the page and on the picture, are translated into Kiswahili, Luganda, French and Arabic.

### Phase 5, idea 5: arrival date and delivery cost on every product
- Every product preview and product page now has a delivery box: "Arrives by Sun, 27 Dec", "Delivery to Kampala: USh 5,000", "Express tomorrow: USh 10,000", "Free delivery on orders over …" and how many pickup points the town has. The shopper picks their town once in "Deliver to".
- Catalogue cards say "By 27 Dec · USh 5,000" (or "Free delivery") instead of "Delivery at checkout". Before a town is chosen they show the lowest delivery fee.
- The numbers come from the same delivery zones, fees, free-delivery threshold and delivery promises checkout charges, and the day is counted in the country's own time zone. Closed zones, zones in another currency and switched-off delivery types are never promised; a town with no zone is told "We do not deliver to … yet".
- The town is remembered on the device and starts the checkout city. Signed-in shoppers see their saved address town until they pick another. Everything is translated into Kiswahili, Luganda, French and Arabic.

### Phase 5, idea 6: fair price badge and 30-day price history
- Every product option's price is now written down each day (and straight away when a seller edits it or a price schedule applies), keeping the day's lowest, highest and latest price and the seller's "was" price. Rows remove themselves after 120 days.
- Product previews show a badge: "Lowest price in 30 days", "Below its usual price" or "Fair price: its usual price", or a plain "Higher than its usual price of …". "See the price history" opens a small 30-day chart with the lowest, highest and usual price.
- A "was" price is checked against what was really charged in the last 30 days. If it never was, the struck-through old price is hidden on the preview and the shopper is told why.
- Nothing is judged until two weeks of prices exist, so the badges start appearing about two weeks after this goes live; the chart appears from the second day. Catalogue cards still show the seller's discount; checking those too is a possible next step.
- All new words are translated into Kiswahili, Luganda, French and Arabic.

### Phase 5, idea 7: chat with sellers, translated
- Shoppers and sellers each write in their own language. Every message now remembers the language its writer had chosen on the site, and the other side sees it in theirs: a Luganda question reaches an English-speaking seller in English, and the seller's English reply reaches the shopper in Luganda.
- Each translated message says which language it came from, and "Show original" switches back to the exact words written. Translations are made once per message and language and kept with the message, so reading a chat again costs nothing.
- Your own messages, and messages already in your language, are never translated. Older messages with no known language get a "Translate" button instead of being translated automatically.
- Translation uses the AI service. When it is switched off or busy, the page says so once and shows the messages as written. A person who has restricted optional processing in their privacy settings keeps their words out of AI, and the other side sees their messages as written.
- The seller's message page, the shopper's message page and the "Contact the seller" form all say "Write in your own language".

### Storefront fixes: movable buttons, delivery in one row, MoMo first
- The voice assistant and Easy view (Aa) buttons can be dragged anywhere on the screen, on phones and computers, and stay where they were put on every page. A short tap still opens them, and their panels open beside them. Shift and the arrow keys move them from the keyboard, and Easy view has "Put them back in the corners".
- At checkout the delivery choices (standard, express, pickup) sit side by side in one row, like the payment choices. On phones, each section's label and heading share one line.
- Mobile money is now chosen by default. If a market has it switched off, the next available way to pay is chosen instead.

### Phase 6, idea 1: shop on WhatsApp
- Shoppers can message the Classic Mart WhatsApp number and shop in the chat: type what they want in their own words ("rice 5kg", "phone under 500,000", "cheaper ones"), pick from a list, see the price, stock and seller, choose a size or colour, and add to a cart. English, Kiswahili, Luganda, French and Arabic; the chat follows the shopper's language or they can pick one.
- Payment never happens inside WhatsApp. "Pay now" sends a private 7-day link to the site's normal checkout with the items, the phone number filled in and "Send my order updates on WhatsApp" already ticked. The cart page says "Your cart from WhatsApp". No account is needed.
- "My orders" in the chat lists the last orders placed with that phone number, status only. Gift orders are never shown there.
- At checkout, buyers can tick "Send my order updates on WhatsApp to this phone number". They get a message when the order is confirmed, paid, being prepared, on the way, delivered, cancelled or refunded: a normal message within 24 hours of their last chat message, the approved template after that. A refused update is retried up to three times.
- The footer shows "Shop on WhatsApp" with a one-tap link.
- Everything stays off until a WhatsApp Business account is connected (see `docs/production/WHATSAPP.md`). Meta's webhook calls must carry a valid signature, each message is answered once, phone numbers are stored only as a keyed hash, chats are deleted 30 days after the last message, and one number can send up to 60 messages an hour.

### Phase 6, idea 2: order by SMS or USSD
- Shoppers with any phone can now shop without data. By SMS they text what they want to the shop's number and get products back as numbered lines; replying with a number opens a product, adds it to the cart or buys it, and "Pay" sends a private link to pay on the site with Mobile Money or card.
- By USSD they dial the shop's code and use short menus: Find products, My cart, My orders and Language. Buy now or Pay sends the pay link by SMS, because a USSD screen cannot open links. Every screen fits in 180 characters and "0. Menu" goes back.
- It is the same assistant as Shop on WhatsApp, in English, Kiswahili, Luganda, French and Arabic. SMS and USSD share one cart per phone number. The cart page says "Your cart from SMS".
- The footer shows "Order by SMS" and "Shop by USSD" with the number and code once they are set.
- Everything stays off until an Africa's Talking account is connected (see `docs/production/SMS_USSD_SHOP.md`). The callback URLs end in a long secret token and answer 404 without it; each SMS is answered once and one number can send up to 60 messages an hour.

### Phase 6, idea 3: try at the door, pay only for what you keep
- Sellers can mark a product "Let buyers try this at the door" from the product page in their workspace. It takes effect at once and does not send the product back to review. Good for clothes, shoes and similar items.
- Those products say "Try it at the door. Give back what you do not want to the rider and pay only for what you keep." in the product preview, and "Try at the door" in the cart and on order tracking. The choice is fixed on each order line when the order is placed.
- At the door, the rider's job page lists those items. The rider counts what the buyer gives back and saves it before confirming delivery with the buyer's code. The buyer must keep at least one item; a parcel refused in full is a failed delivery as before. For a cash order the page shows the reduced amount to collect.
- On delivery, cash due drops by the value of what was given back, and the order shows those items as given back at the door, not delivered. Order tracking says "given back at the door".
- The rider brings the items back with the cash. A different warehouse operator receives them from the delivery's record. Finance cannot reconcile the cash until they are received; then the reduced cash reconciles cleanly.
- Finance's refunds page lists "Given back at the door" items that are ready, each with one "Refund these items" button that books the exact line amounts. For cash orders a second operator completes it as "not collected at the door", which leaves the cash account at exactly what the rider handed over. For paid orders it refunds the buyer through the normal refund checks. Sellers are not paid for items given back.

### Phase 6, idea 4: share delivery with neighbours
- A market's administrator can now give each delivery area a shared trip: a lower fee, the weekdays the trip runs, and a cut-off hour. It is set under Settings, "Shared delivery", one form per area. The shared fee must be lower than the area's usual delivery fee, and a stale form cannot overwrite a newer setting. Every change is audited.
- On the product preview, shoppers in that area see "Share the ride with neighbours on Thu 24 Dec: USh 2,000" under the usual delivery line, and "3 neighbours are already on that trip" once two or more orders are on it. A count of one is never shown, so it cannot point at a single household.
- At checkout, under standard delivery, they can tick "Share the ride with neighbours. Pay USh 2,000 instead of USh 5,000. It comes on Thu 24 Dec." The order confirmation and order tracking show the shared trip day.
- The lower fee is fixed when the order is placed. Nobody pays more later and nobody needs a refund when more neighbours join, because the saving comes from one rider trip, not from dividing a fee after the fact. If free delivery already applies, the shopper simply keeps free delivery. Gifts never ride a shared trip, because the receiver picks the time.
- Orders placed before the cut-off hour (country time) can join tomorrow's trip, if one runs; later orders join the next trip day after that. If the trip day changes between review and ordering, checkout asks the shopper to review again.
- The shipment carries the trip day and is due by the end of that day. The warehouse's Delivery Operations page lists "Shared trips with neighbours", one row per area and day with the number of parcels, and "Show this trip" lists just those shipments so one rider can take them all. Only shipments inside the warehouse's own scope are counted.

### Phase 6, idea 5: ask people who bought it, with photo and video reviews
- The questions part of every product preview is now "Ask people who bought it". When a shopper asks, the seller is asked as before, and up to five people who already received that product get a notification: "Someone asked about Canvas shoes … You bought it, so your answer helps." Each person is asked at most once a day; the shopper who asked and the seller's own staff are never asked.
- Anyone who received the product can answer, once per question, from the product preview. Their answers show next to the seller's, marked "Bought this". Shoppers never see who answered. People who bought it also see the questions still waiting for an answer, with a box to answer right there; the notification link opens that question.
- Signed-in shoppers can report an answer. Three reports from different shoppers hide it and send it to moderation as a risk signal. The person who wrote it cannot report their own answer, and the seller cannot hide answers.
- Reviews can now carry up to four photos and one video of up to 60 seconds (30 MB). The buyer picks them in the review form; they upload with the review while it waits for moderation, and moderators see them on the review before publishing. Nothing is public until the review is published.
- Photos are re-encoded, which drops their hidden location and camera data. Phone videos keep their recording place in metadata boxes; those boxes are blanked in place before the file is stored, so the video still plays but carries no location. Files that are not real images or videos are refused and every upload is scanned.
- Published reviews show the photos as thumbnails (tap for the full photo) and the video plays in place, with seeking. The reviews list can be filtered to reviews with photos or videos.

### Phase 6, idea 6: neighbourhood pickup agents
- Any signed-in, verified shop owner can apply from "Become a Pickup Agent" in the footer (`/pickup-agent`) with the shop's name, kind of shop, town, address, phone and opening hours. One application per person. The shop is hidden from checkout until it is approved.
- The market's country administrator approves, turns down or pauses shops under Settings, "Shared delivery", in the new "Neighbourhood pickup agents" list, and sets the fee per parcel in the market's currency. Nobody can decide on their own shop, and a pause needs a reason. The shop owner gets a notification each time.
- Approved shops appear at checkout under pickup as "Neighbourhood shop: name — town". Cash on delivery is switched off for them, on the page and on the server, because shops hold parcels, not cash. Mobile money stays the default.
- The rider's job shows "Take To Pickup Shop" with the shop's address, phone and hours instead of the buyer's address. The shop's own page shows the handover code for each parcel on its way; the rider enters it as the delivery code, with the usual photo.
- When the parcel reaches the shop, the buyer gets a notification and their own six-digit collection code on order tracking (only after they verify). Before that, tracking shows where to collect and no code, and the rider's code is never shown to the buyer for these orders.
- The shop enters the buyer's code to hand the parcel over. Five wrong codes lock that parcel for 15 minutes. The shop never sees the buyer's code. On handover the fee is posted to the ledger (pickup agent expense against the shop's payable) once per order, and the shop's page shows parcels waiting, parcels on their way and what it earned this month.
- New test: `test/pickup-agents-live.test.js` covers applying, approval, the checkout rules, the rider handover, wrong and right codes, the fee and a second handover being refused.

### Phase 6, idea 7: seller trust score on each product
- Every product preview now shows the seller's trust score (0 to 100) under "Sold by", with its level (Excellent, Very good, Good or Mixed record) and the facts behind it. The "Listing & seller" facts list shows it too, and the seller's page has a "How this seller does" card.
- The score is built only from things the seller controls, over the last 180 days: parcels handed over within 2 days of the order (40%), ratings from buyers who received the product (30%), returns for problems such as damaged, wrong, not as described, missing parts or suspected fake (20%), and questions answered within 2 days (10%). Changes of mind and rejected return claims do not count against the seller.
- A seller needs five delivered orders before getting a number. Until then buyers see "New seller" and the facts that exist, never a low score made from too little data. A part without enough data is left out and the others are weighted up.
- The worker measures each verified seller every six hours (25 sellers a minute) and saves the result on the store without changing its version or dates, so it never clashes with a seller saving their settings. The catalogue carries only the score and level; the product and seller pages carry the full facts.
- New test: `test/seller-trust-live.test.js` covers the rules on their own and a live seller measured from parcels, returns, reviews and questions, then shown on the product and the seller page.
