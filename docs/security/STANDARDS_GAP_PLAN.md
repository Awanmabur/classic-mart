# Classic Engineering Standard and Security Master Standard: gap plan

Scope: Classic Engineering Standard (CES v1.1) and Security Master Standard (610 SEC controls),
checked against the Classic Mart source on the combined release line (PR 23).
This is an engineering gap list from source inspection and local test runs. It is not an
audit result or certification. Organisational controls (policy, training, cloud-account MFA,
restore drills, vendor reviews) need evidence from their owners and are tracked in the
control register (phase 6).

## Baseline already in place (source and test evidence)

| Area | Evidence |
|---|---|
| Password hashing (SEC-062/063) | Argon2id via `argon2` |
| Session rotation, cookie flags (SEC-102..107) | `docs/ASVS_SELF_REVIEW.md`, auth/session tests |
| CSRF (SEC-139) | `src/middleware/csrf.js`, `test/app.test.js` |
| Nonce-based script CSP, frame-ancestors (SEC-130/131) | `src/app.js` helmet config |
| JSON-in-HTML escaping (XSS) | `jsonForHtml` in `src/services/seo.js` |
| Payment success only after provider verification (SEC-301) | `verifyAndApplyPayment`, Pesapal IPN processing |
| Upload malware scanning (SEC-290) | `src/services/malware.js` (ClamAV) |
| Non-root container, SBOM, Trivy, provenance (SEC-349/453/456) | `Dockerfile`, `.github/workflows/ci.yml` |
| Static security gate | `npm run security:check` |

## Gaps and phases

| Phase | Gap | Controls | Status |
|---|---|---|---|
| 1 | No `Permissions-Policy`; no CSP violation reporting; no `security.txt` disclosure contact | SEC-134, SEC-538, CES 18, CES 66 | Done in this PR |
| 2 | Actions pinned by tag not SHA; Docker base image not pinned by digest; one moderate npm advisory | SEC-402, SEC-443, CES 56 | Done |
| 3 | Password rules force character classes; no common/breached password blocklist | SEC-065, SEC-066 | Done |
| 4 | About 25 copies of CSV formula-neutralising helpers with slightly different rules | SEC-296, CES 35 | Done |
| 5 | CSP allows `'unsafe-inline'` styles (55 inline `style=""` attributes) | SEC-130 | Staged: report-only policy added; enforcement after UI threads land |
| 6 | No control register with per-control status and evidence | CES 67, SEC-581..610 | Done (first pass) |

## Phase 1 details

- `Permissions-Policy` grants only what the storefront uses: microphone (voice search),
  camera (photo search), passkeys, Web Share and clipboard write, each to this origin only.
  Everything else (geolocation, payment, USB, topics, sensors) is denied.
- CSP now carries `report-uri /csp-report` and `report-to csp-endpoint`, with a
  `Reporting-Endpoints` header. `/csp-report` accepts at most 16 KB, is rate limited,
  stores nothing, and logs only the directive and URL paths (query strings dropped,
  because they can carry reset or payment tokens).
- `/.well-known/security.txt` (RFC 9116) lists `SECURITY_CONTACT`
  (default: the public contact address already in `llms.txt`), an expiry 180 days ahead,
  English, and its canonical URL. `/security.txt` redirects to it.
  Owner action: set `SECURITY_CONTACT` to a monitored security inbox if one exists.

## Phase 2 details

- Every third-party GitHub Action is pinned to a full commit SHA, with the tag kept as a
  comment for update tooling. A contract test fails if any remote `uses:` is not a SHA.
- Both Dockerfile stages use `node:24-bookworm-slim` pinned by its multi-arch index digest.
  To update: resolve the new digest for the same tag, change both `FROM` lines, and let CI's
  Trivy scan and container checks run. The runtime stage still runs `apt-get upgrade`.
- `semver` (via `sharp`) moved from 7.8.5 to 7.8.6 for GHSA-rfgr-cjwv-66j6. `npm audit`
  now reports 0 vulnerabilities.

## Phase 3 details

- `src/core/password-policy.js` replaces the upper/lower/digit rules for signup, reset and
  password change with NIST SP 800-63B-4 style checks: 12 to 128 characters, spaces and
  passphrases allowed, and refusal of passwords that are mostly a common breached base word
  (also after `@`→a, `0`→o style substitutions and trailing digits), repeated or sequential
  characters, or the person's own email name or display name. The check runs locally; no
  password or hash leaves the server.
- Validation failures on signup, reset and password change now show one readable sentence
  instead of the raw JSON list of validation issues they showed before.
- The reset-password page listed rules the server did not enforce (8 characters, uppercase,
  number). It now states the real rules, with the same layout.
- Operator recovery scripts keep their own stricter checks.

## Phase 4 details

- `src/core/csv.js` holds the single CSV cell rule. The 32 local copies in services and
  routes now use it; exported names (`financeCsvCell`, `supportCsvCell`, ...) are kept as
  aliases so callers and tests are unchanged.
- Four copies were weaker than the rest and are now covered: the platform data export
  (`stage9.js`) ignored formulas behind leading spaces or tabs and left cells unquoted; the
  wallet statement, payout export and finance report ignored leading control characters.
- `test/csv-cell.test.js` covers the rule and fails if a local formula check reappears.

## Phase 5 status (staged)

Removing `'unsafe-inline'` from `style-src` needs about 20 dashboard partials that draw bars
with `style="width:<%= n %>%"`, static inline styles in policy pages, four printable
documents with `<style>` blocks, and HTML built in browser scripts. Those files are being
changed by the dashboard-speed and product-preview work, so enforcement waits until that
work merges. This PR adds the measuring step the standard asks for (CES 18 staged
rollout): set `CSP_STYLE_REPORT_ONLY=true` to send a report-only nonce style policy that
blocks nothing and reports every inline style through `/csp-report`. It is off by default
so normal visitors send no extra report requests.

## Phase 6: registers

- `SEC_CONTROL_REGISTER.csv`: all 610 SEC controls with domain, priority, release-blocker
  flag, status, evidence and owner (second pass below).
- `CES_REGISTER.md`: the 70 CES sections with status and evidence or gap.
- Statuses come from source inspection and local tests, not production evidence.

## Phase 7: full control assessment and the gaps it found

Every control now has a status. Counts: 145 Pass, 149 Partial, 7 Fail, 63 N/A,
240 owner evidence needed (hosting, DNS, email, cloud, staff devices, policies, alerting),
6 not assessed (they need testing or data this repository cannot provide).

Code gaps fixed in this phase:

| Control | Gap | Fix |
|---|---|---|
| SEC-110 | Rolling sessions never expired while used ("remember me" rolled for ever) | Absolute lifetime: 30 days, 12 hours for privileged roles; mobile refresh rotation capped at 90 days |
| SEC-136 | Low-data toggle redirected to any Referer that started with the site origin, so `https://site.example.evil.test` passed | Parsed same-origin check (`sameOriginReturn`) |
| SEC-233/264/274 | Production accepted plaintext MongoDB/Redis URIs | Launch gate refuses non-TLS URIs unless `DATA_PLAINTEXT_PRIVATE_NETWORK=true` is set deliberately |
| SEC-243/526 | No history secret scan | Gitleaks over all 381 commits: 16 findings, all reviewed false positives (path allowlist for the generic rule in `.gitleaks.toml`); CI `secret-scan` job gates promotion |
| SEC-445/522 | No automated dependency update monitoring | `.github/dependabot.yml` for npm, Actions and the base image |

Remaining Fail rows need work outside the code: an adaptive bot challenge (SEC-178,
a product decision), DAST (SEC-524) and an independent penetration test
(SEC-529/530/532/603/604).

## Phase 5b plan: remove `'unsafe-inline'` from `style-src`

Inventory on top of PR 25: 55 `style=""` attributes in 26 views (18 of them dynamic bar
widths/heights), 4 printable documents with `<style>` blocks, and 2 bar widths built in
browser scripts (`public/product-preview.js`, `public/script.js`). Email HTML in
`src/services/mail.js` is outside the page CSP and stays.

1. Add `public/utilities.css` with 1% steps: `.u-w-0`..`.u-w-100` and `.u-h-0`..`.u-h-100`.
   Replace each dynamic `style="width:<%= n %>%"` with the matching class, rounding the same
   way the template already does. No JavaScript, identical rendering.
2. Move the 37 static inline styles (policy pages, mobile-app, offline, rewards) into
   named classes in the existing page stylesheets.
3. Give the four printable `<style>` blocks the request nonce (`nonce="<%= cspNonce %>"`).
4. Switch the two script-built bars to the same utility classes.
5. Turn on `CSP_STYLE_REPORT_ONLY` in staging and browse every workspace until
   `/csp-report` logs nothing, then drop `'unsafe-inline'` from `style-src` and add a
   test that fails on any new `style="` in `views/`.

Steps 1-4 touch dashboard partials and the product preview. They are ordered after
PR 25 and the preview fixes merge so the branches do not conflict, and the visual
regression workflow (`ui-regression.yml`) is the check that nothing moved.
