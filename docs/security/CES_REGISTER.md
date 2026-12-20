# Classic Engineering Standard (CES v1.1) register: Classic Mart

Status vocabulary follows CES 67: Verified, Partial, Not tested, Blocked, Not applicable.
"Owner" means the evidence sits outside this repository (accounts, processes, live
measurements). Evidence below is repository evidence from source inspection and local test
runs on 20 December 2026; it is not production evidence. Per-control security detail is in
`SEC_CONTROL_REGISTER.csv`.

Verified coverage today cannot be stated as a percentage honestly: most sections have
not had a dedicated check. The table records where each section stands and what is next.

| CES | Section | Status | Evidence or gap |
|---|---|---|---|
| 1 | Development targets | Not tested | No recorded Lighthouse/CWV baseline per route and device. |
| 2 | Speed and performance | Partial | Versioned immutable assets, compression, SSR pages; dashboard speed work in progress in a separate thread. No field CWV data. |
| 3 | Technical SEO | Partial | Generated sitemaps, robots.txt, canonical URLs, noindex on errors (`src/routes/discovery.js`, `src/services/seo.js`). |
| 4 | Structured data | Partial | JSON-LD from visible data via `jsonForHtml`; not validated against Rich Results here. |
| 5 | AI search optimisation | Partial | `llms.txt`, AI crawlers allowed on public pages. No per-bot policy decision recorded (owner choice). |
| 6 | Planning and business architecture | Owner | Product charter (CES 70A) not in repository. |
| 7 | Software architecture | Partial | Modular monolith (`docs/architecture.md`). |
| 8 | Frontend engineering | Partial | Shared shell and dashboards; preview defects handled in a separate thread. |
| 9 | UI/UX | Not tested | |
| 10 | Accessibility | Partial | axe Playwright suite (`tests/e2e/accessibility.spec.js`, CI). No manual screen-reader evidence. |
| 11 | Backend engineering | Partial | Transactions, idempotency keys, rate limits, health/readiness endpoints. |
| 12 | Database integrity | Partial | Integer minor units for money, indexes (`src/core/indexes.js`), migration plan script. |
| 13 | API engineering | Partial | Zod schemas and structured errors. No OpenAPI contract. |
| 14 | Application security | Partial | See SEC register (145 Pass, 149 Partial, 7 Fail); CSP styles still allow inline (SEC-130). |
| 15 | Authentication | Partial | Argon2id, MFA/passkeys, session rotation; password policy now length + blocklist (SEC-064..066). |
| 16 | Authorization | Partial | Server-side role/scope checks and live tests; no independent test evidence. |
| 17 | Multi-tenancy | Partial | Store/country scoping with live tests; no independent cross-tenant test evidence. |
| 18 | Encryption, secrets, HTTP security | Partial | HSTS, nonce script CSP, Permissions-Policy, CSP reporting, security.txt. Inline styles remain. |
| 19 | Infrastructure security | Owner | Container non-root and Trivy-scanned in CI; host/firewall evidence is owner-held. |
| 20 | Bot and abuse protection | Partial | Global and per-operation rate limits, IDS/IPS shield. |
| 21 | Privacy and compliance | Partial | Export/deletion requests (`src/services/privacy.js`); legal review is owner-held. |
| 22 | Payments | Partial | Provider status verification, idempotency, reconciliation pages; Pesapal IPN unsigned (see SEC-158). |
| 23 | End-to-end functionality | Partial | Functionality and integration audits in `npm run release:check`. |
| 24 | Real-time | Not applicable | No live channel in scope; polling where needed. |
| 25 | Offline | Partial | PWA service worker and offline page. |
| 26 | Notifications | Partial | Mail/SMS verification scripts; SPF/DKIM/DMARC owner-held. |
| 27 | Files and media | Partial | Upload validation, ClamAV scanning, private evidence storage. |
| 28 | Third-party integrations | Partial | Timeouts and retries for providers; webhook replay controls. |
| 29 | AI features | Partial | Server-side provider, input limits, no tool or DB access for the model (SEC-566). |
| 30 | Localisation | Partial | Country, currency and phone handling. |
| 31 | Reporting and admin | Partial | Role-scoped reports; CSV exports now share one formula-safe rule (SEC-296). |
| 32 | Scalability | Not tested | `npm run load:smoke` exists; no recorded load test result. |
| 33 | Reliability | Partial | Health/readiness checks; SLOs not defined. |
| 34 | Testing | Partial | ~930 automated tests plus Playwright; live-DB tests need MongoDB (run in CI). |
| 35 | Code quality | Partial | Import/syntax/project checks; dead-code cleanup in a separate thread. |
| 36 | Git and source management | Owner | Branch protection and access reviews are repository settings. |
| 37 | DevOps and deployment | Partial | CI gates, staged promotion by exact SHA, deploy smoke test. |
| 38 | Monitoring | Partial | Structured redacted logs, Prometheus metrics endpoint, SIEM export; alert routing owner-held. |
| 39 | Backup and DR | Owner | `npm run backup:drill` exists; restore evidence owner-held. |
| 40 | Incident management | Owner | Incident records exist in the app; runbook exercises owner-held. |
| 41-45 | Growth, CRO, billing, support, FinOps | Not tested | Seller subscriptions and support desk exist; business metrics owner-held. |
| 46 | Mobile and desktop | Partial | PWA only (`docs/MOBILE_PWA_READINESS.md`). |
| 47 | Documentation | Partial | README, setup, architecture, threat model, route map. No ADR set. |
| 48-54 | Governance guidance | Not applicable | Reference material, not controls. |
| 55 | Threat modelling | Partial | `docs/THREAT_MODEL.md`; no abuse-case inventory review date. |
| 56 | Supply chain | Verified (repo) | Lockfile, Actions pinned to SHAs, base image digest, SBOM, provenance, `npm audit` 0 known, full-history secret scan, Dependabot. |
| 57 | Domain, DNS, TLS, email identity | Owner | |
| 58 | Cache correctness | Partial | Private responses `no-store` by default; guest pages opt into short caching. |
| 59 | Data governance | Owner | No data dictionary or classification table yet. |
| 60 | Workflow state machines | Partial | Payment/order states, idempotency and concurrency audit (`npm run audit:concurrency`). |
| 61 | Release gates | Partial | `npm run release:check`; release report template (CES 70D) not used yet. |
| 62 | Business continuity | Owner | |
| 63 | Search operations | Partial | Eligibility-based sitemaps; Search Console evidence owner-held. |
| 64 | Assurance profile | Partial | Marketplace profile: inventory, seller isolation, checkout, refunds covered by tests; feeds not set up. |
| 65 | AI agent safety | Verified (process) | Agent work on feature branches through PRs; no production actions. |
| 66 | Vulnerability management and disclosure | Partial | security.txt published; no DAST or independent penetration test recorded (SEC-524, SEC-529 Fail). |
| 67 | Evidence scoring | Partial | This register and `SEC_CONTROL_REGISTER.csv` (new). |
| 68 | Lifecycle and decommissioning | Owner | |
| 69 | Ownership and cadence | Owner | Owner column in the registers is TBD. |
| 70 | Templates | Partial | Registers follow template B; charter and release report not filled. |
