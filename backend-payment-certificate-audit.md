# Backend Payment (Chapa) & Certificate Flow Audit

**Scope (Read-Only):**
- `prisma/schema.prisma`
- `src/app.ts`
- `src/middlewares/auth.middleware.ts`
- `src/middlewares/error.middleware.ts`
- `src/modules/payments/*` (`payments.routes.ts`, `payments.schema.ts`, `payments.controller.ts`)
- `src/modules/certificates/*` (`certificates.routes.ts`, `certificates.schema.ts`, `certificates.controller.ts`)

---

## 1. End-to-End Flow Summary

### A. Payment (Chapa API v2) Flow

1. **Payment Creation (Pre-requisite via PostgreSQL Triggers / Applications Module):**
   - When an application is approved, PostgreSQL's `create_payment_on_approval` trigger inserts a `pending` row in `payments` (`amount` from `membership_types.annual_fee`, `currency = 'ETB'`). PostgreSQL enforces a partial unique index `uq_one_pending_payment` on `(application_id) WHERE status = 'pending'` (documented in `prisma/schema.prisma:99-100`).
2. **Checkout Initiation (`POST /api/payments/:id/chapa/initialize`):**
   - Validates UUID `:id` and optional `{ return_url }` (`payments.schema.ts:8-12`, `payments.controller.ts:230-232`).
   - Fetches `payments` with `applications`, checks existence (`404`), **strictly enforces owner-only access** (`payment.applications.user_id === req.user.id`, `403`), and confirms `payment.status === 'pending'` (`400`) (`payments.controller.ts:234-249`).
   - Converts `payment.amount` (stored in PostgreSQL as ETB `Decimal(12,2)`) into **integer cents** via `Math.round(Number(payment.amount) * 100)`, requiring `>= 100` (`payments.controller.ts:252-255`).
   - Generates a ≤ 20-character `merchant_reference` (`tx_ref`): `` `SEE-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`.slice(0, 20) `` (`payments.controller.ts:145-149, 258`).
   - Builds `return_url` from body `return_url` or `${CORS_ORIGIN[0]}/profile/payment-callback` with `?tx_ref=<tx_ref>` appended, but **only includes `return_url` in the Chapa payload if it starts with `https://`**. Includes `callback_url` (`${APP_BASE_URL}/api/payments/chapa/webhook`) **only if `APP_BASE_URL` starts with `https://` and is not `localhost` / `127.0.0.1`** (`payments.controller.ts:269-299`).
   - Sends `POST https://api.chapa.global/v2/payments/hosted` with `Authorization: Bearer ${CHAPA_SECRET_KEY}` and `Idempotency-Key: ${tx_ref}` (`payments.controller.ts:301-310`).
   - Extracts `checkout_url` and `chapa_reference` (falling back to the last URL path segment of `checkout_url`), then **updates `payments.reference = tx_ref`** and returns `{ checkout_url, tx_ref, chapa_reference? }` (`payments.controller.ts:312-343`).
3. **Client-Triggered Verification (`GET /api/payments/chapa/verify/:tx_ref`):**
   - Authenticated endpoint; looks up `payments` via `findFirst({ where: { reference: txRef } })` (`payments.controller.ts:352-355`).
   - Enforces **owner or `admin`/`finance`** access (`payments.controller.ts:361-364`).
   - **Idempotency fast-path:** if `payment.status === 'paid'`, returns `200 { verified: true, payment }` immediately (including `certificates`) without calling Chapa (`payments.controller.ts:366-370`).
   - Otherwise calls `GET https://api.chapa.global/v2/payments/${encodeURIComponent(txRef)}/verify`, checks paid status (`success` | `succeeded` | `paid` | `completed` on `data.status` or top-level `status`) and amount match (cents or ETB), updates `payments` to `{ status: 'paid', method: 'chapa', reference: txRef }`, then re-fetches via `findUnique` with `PAYMENT_INCLUDE` (`payments.controller.ts:372-396`).
4. **Server-to-Server Webhook (`POST /api/payments/chapa/webhook`):**
   - Public endpoint mounted in `payments.routes.ts:16`. Raw request body is preserved by `express.json({ verify })` in `src/app.ts:36-42` onto `req.rawBody`.
   - Verifies HMAC-SHA256 signature from `x-chapa-signature` or `chapa-signature` using `CHAPA_WEBHOOK_SECRET` via `crypto.timingSafeEqual` (`payments.controller.ts:72-106`).
   - Extracts reference from `merchant_reference` (v2, top-level or nested `data`) or `tx_ref` / `trx_ref` (v1) (`payments.controller.ts:151-173`).
   - Looks up payment by `reference`, short-circuits with `200` if already `paid`, otherwise re-verifies against Chapa v2 `/verify`, updates `payments.status = 'paid'`, and re-fetches with `certificates` (`payments.controller.ts:411-447`).
5. **Manual Confirmation (`PATCH /api/payments/:id/confirm`):**
   - Restricted to `admin` and `finance` (`payments.routes.ts:19`). Rejects already-paid records (`409`), sets `status: 'paid'`, `method`, and optional `reference`, and re-fetches with `certificates` (`payments.controller.ts:450-482`).

#### Security & Data Integrity Summary
| Check | Status | Details |
| --- | --- | --- |
| Ownership verified? | **Yes** | `initializeChapaPayment` enforces owner-only (`payments.controller.ts:243-245`); `verifyChapaPayment` enforces owner or `admin`/`finance` (`payments.controller.ts:361-364`). |
| Amount verified against DB? | **Partial** | Verified via `isChapaV2AmountMatch` (`payments.controller.ts:127-143`), but accepts both cents and ETB values (see High #2). |
| Currency verified against DB? | **No** | `chapaResult.data?.currency` is never compared against `payment.currency` (see High #1). |
| Idempotent verification? | **Mostly** | Fast-path returns `200` if `status === 'paid'`, and DB trigger uses `ON CONFLICT DO NOTHING`, but concurrent requests lack an atomic conditional update / `$transaction` (see Medium #1). |
| Payment + Certificate atomic? | **DB-level yes, App-level no** | PostgreSQL `BEFORE/AFTER UPDATE` triggers (`set_payment_dates`, `issue_certificate_on_payment`) run atomically inside the `UPDATE payments` statement, but the read → verify → update → re-fetch flow is not wrapped in `prisma.$transaction`. |
| `payments.reference` indexed/unique? | **No** | Neither indexed nor unique in `prisma/schema.prisma:97-113` (see High #3). |

---

### B. Certificate Flow

1. **Generation & Linkage:**
   - Certificates are **not** created by application code. Updating `payments.status` to `'paid'` fires PostgreSQL's `set_payment_dates` trigger (setting `paid_at` and `expires_at = paid_at + 1 year`) and `issue_certificate_on_payment` trigger (`INSERT INTO certificates (payment_id) VALUES (NEW.id) ON CONFLICT (payment_id) DO NOTHING`).
   - Database defaults (`prisma/schema.prisma:40-50`) auto-populate:
     - `id`: `gen_random_uuid()` (`@id`)
     - `payment_id`: `@unique` 1-to-1 FK to `payments(id)`
     - `certificate_number`: `@unique`, `'SEE-' || EXTRACT(year FROM now()) || '-' || lpad(nextval('certificate_number_seq'), 6, '0')`
     - `verification_code`: `@unique`, `replace(gen_random_uuid()::text, '-', '')` (32-char hex string)
     - `status`: `'valid'` (DB check constraint allows `'valid'` | `'revoked'`)
     - `issued_at`: `now()`
2. **Member & Privileged Retrieval (`GET /api/certificates/me`, `GET /api/certificates/:id`):**
   - Both endpoints join `payments -> applications -> membership_types` (`certificates.controller.ts:15-33`) and pass records through `enrichCertificate()` (`certificates.controller.ts:49-103`), adding template-ready fields:
     - `holder_name` (`details.companyName || institutionName || organizationName || nomineeName || application.full_name`)
     - `membership_title`, `membership_category`, `certificate_number`, `issued_at`, `expires_at`, `verification_code`, `verification_url` (`${CORS_ORIGIN[0]}/?verify=${verification_code}`), and `computed_status` (`'revoked'` → `'expired'` if `expires_at < Date.now()` → `'valid'`).
   - `GET /api/certificates/:id` enforces owner or `admin`/`finance` (`certificates.controller.ts:135-138`).
3. **Public Verification (`GET /api/certificates/verify/:code`):**
   - Executes `prisma.$queryRaw` calling PostgreSQL's `verify_certificate(${code})` (`certificates.controller.ts:143-167`), which looks up strictly by `certificates.verification_code`.
   - Returns `404 { error: "Certificate not found" }` if unmatched, or `200 { holder_name, cert_number, issued_on, valid_until, result }`.
   - Properly flags **revoked** (`result: 'revoked'`) and **expired** (`result: 'expired'` when `payments.expires_at < now()`), otherwise `'valid'`.
4. **Admin Revocation (`PATCH /api/certificates/:id/revoke`):**
   - Restricted to `admin` (`certificates.routes.ts:15`). Validates non-empty `revoked_reason` (`certificates.schema.ts:3-5`), verifies existence (`404`), and updates `status: 'revoked'`, `revoked_at: new Date()`, `revoked_reason` (`certificates.controller.ts:169-191`).

---

## 2. API Contract Table

### Payments (`/api/payments`)

| Route | Method | Auth | Request (Params / Query / Body) | Response |
| --- | --- | --- | --- | --- |
| `/api/payments/me` | `GET` | `authenticate` (any logged-in user) | None | `200` `Payment[]` (with `applications.membership_types`, `certificates`), ordered `created_at desc` |
| `/api/payments` | `GET` | `authenticate` + `authorize('admin', 'finance')` | Query: `status?` (`pending`\|`paid`\|`failed`), `method?` (string) | `200` `Payment[]` (with `applications.membership_types`, `certificates`), ordered `created_at desc` |
| `/api/payments/:id/chapa/initialize` | `POST` | `authenticate` (payment owner only) | Param: `id` (UUID)<br>Body (optional): `{ return_url?: string (URL) }` | `200` `{ checkout_url, tx_ref, chapa_reference? }`<br>`400` not pending / `< 100` cents · `403` not owner · `404` missing · `502` Chapa error |
| `/api/payments/chapa/verify/:tx_ref` | `GET` | `authenticate` (owner, `admin`, or `finance`) | Param: `tx_ref` (string) | `200` `{ verified: true, payment }` (with `certificates`)<br>`400` unpaid / amount mismatch · `403` forbidden · `404` missing · `502` Chapa error |
| `/api/payments/chapa/webhook` | `POST` | Public (HMAC-SHA256 via `x-chapa-signature` or `chapa-signature`) | Body: JSON containing `merchant_reference` / `data.merchant_reference` / `tx_ref` / `trx_ref` | `200` `{ received: true, verified: true, payment }` or `{ received: true, verified: false }`<br>`400` missing ref · `401` bad signature · `404` missing payment · `502` Chapa error |
| `/api/payments/:id/confirm` | `PATCH` | `authenticate` + `authorize('admin', 'finance')` | Param: `id` (UUID)<br>Body: `{ method: string, reference?: string \| null }` | `200` `Payment` (with `applications.membership_types`, `certificates`)<br>`404` missing · `409` already paid |

### Certificates (`/api/certificates`)

| Route | Method | Auth | Request (Params / Query / Body) | Response |
| --- | --- | --- | --- | --- |
| `/api/certificates/me` | `GET` | `authenticate` (any logged-in user) | None | `200` `EnrichedCertificate[]` (includes `payments`, `holder_name`, `membership_title`, `membership_category`, `expires_at`, `verification_url`, `computed_status`) |
| `/api/certificates/verify/:code` | `GET` | Public | Param: `code` (`verification_code`) | `200` `{ holder_name, cert_number, issued_on, valid_until, result }` (`result`: `valid`\|`expired`\|`revoked`)<br>`404` `{ error: "Certificate not found" }` |
| `/api/certificates/:id` | `GET` | `authenticate` (owner, `admin`, or `finance`) | Param: `id` (UUID) | `200` `EnrichedCertificate`<br>`403` forbidden · `404` not found |
| `/api/certificates/:id/revoke` | `PATCH` | `authenticate` + `authorize('admin')` | Param: `id` (UUID)<br>Body: `{ revoked_reason: string }` | `200` raw `Certificate` record (`status: 'revoked'`, `revoked_at`, `revoked_reason`)<br>`404` not found |

---

## 3. Issues Found

### Critical
*None found.* Ownership checks, server-side Chapa re-verification on webhooks, and PostgreSQL trigger enforcement prevent direct unauthorized payment confirmation or forged certificate creation.

---

### High

1. **Currency is not verified against `payments.currency` during Chapa verification or webhooks**
   - **Files:** `src/modules/payments/payments.controller.ts:372-380`, `src/modules/payments/payments.controller.ts:426-430`
   - **Details:** `verifyChapaPayment` and `handleChapaWebhook` validate payment status and numeric amount, but never compare `chapaResult.data?.currency ?? chapaResult.currency` against `payment.currency` (`ETB`). A settlement in a different currency with the same numeric value would pass verification.

2. **Ambiguous amount check accepts both integer cents and ETB units (100x underpayment risk)**
   - **Files:** `src/modules/payments/payments.controller.ts:127-143`
   - **Details:** `isChapaV2AmountMatch` returns `true` if `returnedAmount` matches **either** `Math.round(expectedEtbAmount * 100)` (`300000`) **or** `expectedEtbAmount` (`3000`). Because Chapa v2 returns amounts in integer cents, accepting the unmultiplied ETB number means a `30.00 ETB` (`3000` cents) transaction could theoretically satisfy a `3000.00 ETB` payment check.

3. **`payments.reference` has no database index and no uniqueness constraint**
   - **Files:** `prisma/schema.prisma:105-113`, `src/modules/payments/payments.controller.ts:352-355`, `src/modules/payments/payments.controller.ts:411-414`
   - **Details:** Both `verifyChapaPayment` and `handleChapaWebhook` query `payments` by `reference` using `findFirst({ where: { reference: txRef } })`. Without an index, every verification/webhook triggers a sequential scan; without uniqueness (especially combined with free-text `reference` in `confirmManualPayment`), duplicate references can cause `findFirst` to resolve the wrong payment row.

4. **Retrying Chapa checkout overwrites `payments.reference` and orphans in-flight payments**
   - **Files:** `src/modules/payments/payments.controller.ts:258`, `src/modules/payments/payments.controller.ts:332-337`
   - **Details:** Every call to `POST /api/payments/:id/chapa/initialize` generates a new `tx_ref` and overwrites `payments.reference` *after* calling Chapa. If a member opens checkout #1 (`ref_1`), triggers checkout #2 (`ref_2`), and then pays checkout #1, Chapa's webhook/callback for `ref_1` returns `404` because `payments.reference` now holds `ref_2`—leaving a paid member stuck in `pending` without a certificate. Likewise, a DB failure between Chapa init (`line 301`) and `prisma.payments.update` (`line 332`) permanently drops `tx_ref`.

5. **Webhook signature verification accepts a payload-independent static hash via `chapa-signature`**
   - **Files:** `src/modules/payments/payments.controller.ts:79-106` (specifically lines `96` and `102`)
   - **Details:** `secretHash = HMAC_SHA256(webhookSecret, webhookSecret)` is constant and never covers `req.rawBody`. Additionally, if `x-chapa-signature` is present and *invalid*, supplying a matching `chapa-signature` still returns `true`. Although `handleChapaWebhook` re-verifies with Chapa before marking paid, accepting a static hash weakens webhook authenticity and enables spoofed requests to trigger DB lookups and outbound Chapa API calls.

---

### Medium

1. **Non-atomic read-check-update-refetch flow lacks `prisma.$transaction` / conditional `updateMany`**
   - **Files:** `src/modules/payments/payments.controller.ts:352-396`, `src/modules/payments/payments.controller.ts:411-447`, `src/modules/payments/payments.controller.ts:454-482`
   - **Details:** While PostgreSQL's triggers guarantee that `UPDATE payments SET status = 'paid'` and `INSERT INTO certificates` occur atomically inside the DB update statement, the application performs separate `findFirst`/`findUnique` → `update` → `findUnique` queries outside a transaction and without a conditional `WHERE status <> 'paid'` guard. Concurrent `verify` + `webhook` or concurrent `confirmManualPayment` requests can both pass the status check, issue duplicate Chapa calls, or overwrite `method`/`reference`.

2. **Unvalidated `return_url` host in `initializeChapaPayment` (open redirect risk)**
   - **Files:** `src/modules/payments/payments.schema.ts:8-12`, `src/modules/payments/payments.controller.ts:276-295`
   - **Details:** `initializeChapaSchema` accepts any syntactically valid URL; any `https://` URL is forwarded to Chapa with `?tx_ref=...` appended without verifying its origin against `CORS_ORIGIN`.

3. **No request timeout on outbound Chapa `fetch()` calls**
   - **Files:** `src/modules/payments/payments.controller.ts:177-186`, `src/modules/payments/payments.controller.ts:301-310`
   - **Details:** Neither `fetch()` call passes an `AbortSignal.timeout(...)`, allowing hung upstream connections to tie up Express request handlers indefinitely.

4. **JWT `authenticate` middleware does not re-check `users.is_active` or current `users.role`**
   - **Files:** `src/middlewares/auth.middleware.ts:19-48`
   - **Details:** Tokens remain valid for 7 days purely on signature verification. A deactivated or demoted `admin`/`finance` user retains access to `PATCH /api/payments/:id/confirm` and `PATCH /api/certificates/:id/revoke` until token expiration.

5. **No admin/finance endpoint to list all certificates**
   - **Files:** `src/modules/certificates/certificates.routes.ts:12-15`
   - **Details:** Only `/me`, `/verify/:code`, `/:id`, and `/:id/revoke` exist. Admins have no `GET /api/certificates` endpoint to search, filter (e.g., `valid`/`revoked`/`expired`), or paginate certificates directly.

6. **No rate limiting on public certificate verification or webhook endpoints**
   - **Files:** `src/app.ts:23-58`
   - **Details:** Neither `GET /api/certificates/verify/:code` nor `POST /api/payments/chapa/webhook` is protected by rate limiting, exposing them to brute-force/enumeration traffic and webhook flood attacks.

---

### Low

1. **`PATCH /api/certificates/:id/revoke` is not idempotent and returns an un-enriched payload**
   - **Files:** `src/modules/certificates/certificates.controller.ts:169-191`
   - **Details:** Revoking an already-revoked certificate silently overwrites the original `revoked_at` and `revoked_reason` instead of returning `409 Conflict`. It also returns the raw Prisma record rather than passing through `enrichCertificate()` (inconsistent with `GET /me` and `GET /:id`), and no `revoked_by` admin ID is tracked.

2. **Public `GET /api/certificates/verify/:code` only matches `verification_code` (not `certificate_number`) and omits metadata**
   - **Files:** `src/modules/certificates/certificates.controller.ts:143-167`
   - **Details:** Calling `verify_certificate(${code})` only matches the 32-char `verification_code`; users entering the printed `certificate_number` (e.g. `SEE-2026-000001`) get `404`. Response also omits `membership_title`, `membership_category`, and revocation details.

3. **Raw Chapa API error payloads leaked to clients**
   - **Files:** `src/modules/payments/payments.controller.ts:189`, `319`, `374`, `378`; `src/middlewares/error.middleware.ts:40-46`
   - **Details:** Passing raw `chapaData`/`chapaResult` into `AppError.details` exposes raw third-party gateway responses directly to API consumers.

4. **Unconstrained `method` string in `confirmManualPayment`**
   - **Files:** `src/modules/payments/payments.schema.ts:15-18`, `src/modules/payments/payments.controller.ts:450-474`
   - **Details:** `method` accepts any non-empty string up to 100 chars (including `"chapa"` or inconsistent casing/typos), which can fragment finance reporting and blur gateway vs. manual confirmations.

5. **Webhook returns `404` for unknown references instead of acknowledging cleanly**
   - **Files:** `src/modules/payments/payments.controller.ts:416-418`
   - **Details:** Returning `404` for unrecognized/orphaned references causes Chapa to retry the webhook repeatedly.

6. **Chapa verify response `merchant_reference` is not cross-checked against `txRef`**
   - **Files:** `src/modules/payments/payments.controller.ts:175-192`, `372-380`, `426-430`
   - **Details:** Adding an explicit check that `(chapaResult.data?.merchant_reference ?? chapaResult.merchant_reference) === txRef` further hardens verification against unexpected gateway responses.

---

## 4. Recommended Fixes

1. **Enforce strict Chapa v2 currency, cents-only amount, and `merchant_reference` validation:**
   - Verify `(chapaResult.data?.currency ?? chapaResult.currency)?.toUpperCase() === (payment.currency || 'ETB').toUpperCase()`.
   - Remove the ETB fallback in `isChapaV2AmountMatch` (require exact integer-cents match `Math.round(Number(payment.amount) * 100)`) and verify `merchant_reference === txRef`.
2. **Preserve payment attempt references & index `payments.reference`:**
   - Add a unique partial index on `payments(reference) WHERE reference IS NOT NULL` in PostgreSQL (and reflect in `schema.prisma`), or introduce a `payment_attempts` table mapping multiple `tx_ref` values to one `payment_id` so retried checkouts never orphan an in-flight payment.
   - Persist `tx_ref` *before* calling Chapa (or keep attempt history) so crashes cannot drop a live reference.
3. **Harden Chapa webhook authentication & response behavior:**
   - Require `x-chapa-signature` (or `chapa-signature`) to strictly match `HMAC_SHA256(webhookSecret, rawBody)`; remove the static `secretHash` fallback and fail closed if a present signature header is invalid.
   - Log and return `200 { received: true, ignored: true }` (rather than `404`) for unknown/orphaned references once signature validation succeeds.
4. **Make payment confirmation & verification atomic and race-safe:**
   - Wrap the status transition and re-fetch inside `prisma.$transaction` using a conditional `updateMany({ where: { id: payment.id, status: { not: 'paid' } }, data: ... })` so concurrent `verify` + `webhook` or double `confirm` calls cannot overwrite fields.
5. **Validate `return_url` origin and add Chapa `fetch` timeouts:**
   - Restrict `return_url` to origins listed in `CORS_ORIGIN` and pass `signal: AbortSignal.timeout(15000)` to all Chapa `fetch()` calls.
6. **Tighten auth, manual methods, error sanitization, and rate limiting:**
   - Re-check `is_active` and `role` (or use short-lived access tokens) for privileged routes; restrict `confirmManualPayment.method` to an explicit enum (`bank_transfer`, `cash`, `check`, `mobile_money`, `fee_waiver`); log raw Chapa payloads server-side instead of exposing them in `AppError.details`; add `express-rate-limit` to public routes.
7. **Complete Certificate management & verification UX:**
   - Add `GET /api/certificates` (`admin`, `finance`) with `status`/`search` filters.
   - Guard `PATCH /api/certificates/:id/revoke` against already-revoked certificates (`409`), return the enriched certificate shape, and consider adding `revoked_by` in the database for auditability.
   - Optionally extend public verification to accept either `verification_code` or `certificate_number` and include `membership_title` in the verification response.
