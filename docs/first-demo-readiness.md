# GarmentBiz first-demo readiness

Assessment date: 2026-12-03. This is based on source inspection and automated tests/builds, not a browser session, live database, SMTP provider, or deployment test.

## Recommendation: NOT READY FOR FIRST DEMO YET

The codebase is substantial and the local API tests/build and frontend build pass. Do not describe the product as end-to-end verified yet: email delivery, database migration status, production configuration, and core owner workflows still need a controlled manual run. The requested size/fabric feature also requires schema and API design review and is not implemented.

## Problems found and addressed

- Verification email could be counted successful without Nodemailer confirming recipient acceptance. The mail service now rejects missing/partial SMTP acceptance; a focused regression test was added.
- Sidebar destinations for Low Stock, Material Usage, Production Costing, and Salaries opened an unfinished placeholder. They now open the corresponding existing inventory/production/expense views.
- Native select controls had inconsistent global presentation. Added a shared light-theme style while retaining native keyboard behavior and local component overrides.
- Social metadata title/description did not match the approved positioning, had no image dimensions/type, and used only relative preview image paths. Updated title, description, image metadata, favicon/theme and mobile icon links. The real absolute canonical/OG URLs remain blocked on receiving the production domain.
- One lint error in a legacy unused Materials component was fixed; three unstable empty-array memo dependency warnings were also cleaned up.

## Changed files

- `api/src/modules/auth/email.service.ts`
- `api/tests/auth.service.test.ts`
- `web/index.html`
- `web/src/index.css`
- `web/src/App.tsx`
- `web/src/features/inventory/pages/InventoryPage.tsx`
- `web/src/features/expenses/pages/ExpensesPage.tsx`
- `web/src/features/production/pages/ProductionPage.tsx`
- `web/src/features/purchases/pages/PurchasesPage.tsx`
- `web/src/components/Materials.tsx`
- `web/src/app/providers/LanguageProvider.tsx`
- `docs/first-demo-audit.md`
- `docs/first-demo-readiness.md`

A pre-existing untracked file `web/src/assets/garmentbiz-icon.sv` was present before this work and was preserved; it is not included as an implementation change.

## Features verified by automated checks

- Complete API unit-test suite and TypeScript build (see results below).
- Frontend TypeScript build, Vite bundle, ESLint and translation dictionary audit (see results below).
- Existing Prisma schema validation (no schema change was made).
- All routed sidebar items now resolve to implemented screens rather than the generic placeholder.

## Features still needing manual testing

1. Register a fresh demo user, check SMTP provider logs, open the verification link, and sign in. Provider acceptance is not confirmed delivery.
2. Verify resend, expiry, and reused verification token behavior in a test account.
3. Receive a purchase, inspect movement/FIFO quantities, issue material to a batch, reconcile consumed/returned/wasted amounts, and inspect actual cost.
4. Complete an order with multiple products, issue invoice, record partial and final payments, and verify receivables.
5. Create/edit/void an expense and check audit history and report totals.
6. Create employee invitation, resend/revoke, accept as existing and new accounts, and verify role restrictions.
7. Switch English/Amharic, refresh, sign out/in, and test a second user in the same business.
8. Check dashboard/report API with representative live demo data, then inspect desktop and mobile widths, focus, and browser network/console errors.
9. Verify deployed app/API origin, cookies/CSRF/CORS, SMTP sender/domain, and social previews with WhatsApp, Telegram, Facebook, and LinkedIn debuggers.

No PostgreSQL integration or concurrency tests were run in this pass. No live SMTP, browser, or deployed-host testing was performed.

## Environment configuration: names only

API runtime/configuration names found in templates/source include `DATABASE_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `PUBLIC_FRONTEND_URL`, `JWT_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, `WEB_ORIGINS`, `AUTH_COOKIE_SAME_SITE`, `TRUSTED_PROXY_IPS`, `PORT`, and `NODE_ENV`. Frontend uses `VITE_API_URL`; the unmounted legacy material component also references `VITE_BUSINESS_ID` and `VITE_METER_UNIT_ID` and should not be relied upon. Never place secrets in source or share them in reports.

## External configuration still required

- Provide the actual production website domain. Then configure canonical URL, `og:url`, and absolute HTTPS OG/Twitter image URL. No production domain was found in source/configuration, so none was invented.
- Configure production API URL, CORS allowed origins, cookie/security settings, database URL, SMTP credentials, verified sender, and public frontend URL in the hosting platform. Values were not inspected or printed.
- Confirm which pending migrations are applied in the intended environment before deploying. This task did not connect to Neon or run `prisma migrate status`.

## Database changes proposed but not applied

Order-size and fabric consumption design is in `docs/first-demo-audit.md`, including a full draft SQL migration. It adds product size/material configuration and immutable order size/material snapshots, plus business-scoped composite relations. It is not present as a migration and was not applied. Review it before authorizing implementation.

## Remaining issues by severity

- **CRITICAL:** None confirmed by the limited read-only/local scope in this pass; this is not a security certification.
- **HIGH:** External deployment, database migration status, and real email delivery remain unverified; do not use real customer data until confirmed. Size/fabric-specific planning requested for the demo is not implemented.
- **MEDIUM:** Absolute social metadata requires production domain. Real PostgreSQL concurrency and full browser workflows remain untested.
- **LOW:** An old unmounted direct-fetch `web/src/components/Materials.tsx` remains as maintenance risk. Existing dashboard trend charts show explanatory empty cards because the available API provides aggregates rather than time series.

## Commands

From repository root:

```sh
cd api && corepack pnpm test && corepack pnpm build
cd ../web && corepack pnpm build && corepack pnpm lint && corepack pnpm check:translations
```

Prisma validation, without database access:

```sh
cd api && corepack pnpm exec prisma validate --schema prisma/schema.prisma
```

Local development commands:

```sh
cd api && corepack pnpm dev
cd web && corepack pnpm dev
```

The API and frontend are separate processes. Confirm the frontend's displayed Vite URL and API origin from local configuration before testing; do not infer production URLs from local defaults.

## Verification results for this stabilization pass

- API tests: **27 test files passed, 0 failures** (`corepack pnpm test`).
- API TypeScript build: **passed** (`corepack pnpm build`).
- Prisma schema validation: **passed** (`corepack pnpm exec prisma validate --schema prisma/schema.prisma`); no database was contacted.
- Frontend TypeScript + Vite production build: **passed** (`corepack pnpm build`). Vite reports the existing main JavaScript chunk is larger than 500 kB; this is a performance warning, not a build failure.
- Frontend ESLint: **passed** (`corepack pnpm lint`).
- Amharic translation audit: **passed**, 799 checked UI/toast keys have entries and no checked static text is missing.
- `git diff --check`: **passed**.
- Browser, real SMTP, deployed metadata, live database, and PostgreSQL concurrency checks: **not performed**.

## Values needed for final production metadata

Please provide the real public HTTPS origin, for example the actual deployed host (do not use an example placeholder). From that we can set canonical URL and `og:url` to the site origin and make both social image tags point to the absolute `https://<confirmed-host>/garmentbiz-social-preview.png`. A build-time `VITE_PUBLIC_SITE_URL` setting is not currently wired in this repository; decide whether the host is fixed at build time before adding it. Also confirm the final production frontend URL used by `PUBLIC_FRONTEND_URL` and the API's allowed browser origin list (`WEB_ORIGINS`).
