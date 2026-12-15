# Social Enterprise Ethiopia (SEE) — Membership Management API

REST API backend for the **Social Enterprise Ethiopia (SEE) Membership Management System**, built with **Node.js**, **Express 5**, **TypeScript (ESM)**, **Prisma 7** (`@prisma/adapter-pg`), and **PostgreSQL**.

---

## Tech Stack

- **Runtime & Language:** Node.js (ESM) + TypeScript (`NodeNext`, `ES2023`, `strict`)
- **Framework:** Express 5 (`express`, `cors`, `helmet`, `morgan`)
- **Database & ORM:** PostgreSQL + Prisma 7 (`@prisma/client` + `@prisma/adapter-pg` + `pg`)
- **Validation:** Zod
- **Authentication:** JWT (`jsonwebtoken`) + password hashing (`bcryptjs`)
- **File Uploads:** Multer (stored in `uploads/applications/`, served at `/uploads`)
- **Payments:** Chapa API integration + manual confirmation (`admin`/`finance`)

---

## Critical Database Constraints

> **Do NOT run `prisma migrate reset`, `prisma migrate dev`, or `prisma db push`.**

The PostgreSQL database already contains custom database objects that Prisma migrations would overwrite or break:

- **Triggers & Functions:**
  - `create_payment_on_approval` — automatically inserts a `'pending'` payment row when an application's status changes to `'approved'` (for membership types with a non-null `annual_fee`).
  - `set_payment_dates` — automatically sets `paid_at` and `expires_at` (`+1 year`) when a payment's status becomes `'paid'`.
  - `issue_certificate_on_payment` — automatically creates a row in `certificates` when a payment's status becomes `'paid'`.
  - `verify_certificate(p_code text)` — SQL verification function returning certificate validity status (`valid`, `expired`, `revoked`).
  - Guard triggers (`payments_require_approved_application`, `certificates_require_paid_payment`, `set_updated_at`).
- **Sequences & Indexes:** `certificate_number_seq`, `uq_one_pending_payment` (partial unique index), and `uq_users_email` (case-insensitive expression index).

---

## Project Structure

```text
Backend/
├── generated/prisma/          # Prisma 7 generated client
├── prisma/
│   └── schema.prisma          # Introspected Prisma schema
├── prisma7.config.ts          # Prisma 7 config
├── uploads/applications/      # Uploaded application documents (served at /uploads)
├── src/
│   ├── app.ts                 # Express app setup, middlewares, route mounting
│   ├── server.ts              # Server bootstrap & graceful shutdown
│   ├── config/
│   │   └── prisma.ts          # Prisma 7 singleton + BigInt JSON serializer
│   ├── middlewares/
│   │   ├── auth.middleware.ts     # JWT authenticate & role-based authorize
│   │   ├── error.middleware.ts    # Centralized Express 5 error handler
│   │   └── upload.middleware.ts   # Multer config (5MB max, allowed doc_types)
│   ├── modules/
│   │   ├── auth/              # /api/auth
│   │   ├── memberships/       # /api/memberships
│   │   ├── applications/      # /api/applications
│   │   ├── payments/          # /api/payments
│   │   ├── certificates/      # /api/certificates
│   │   ├── events/            # /api/events
│   │   ├── users/             # /api/users
│   │   └── analytics/         # /api/admin/stats & /api/finance/summary
│   ├── types/
│   │   └── express.d.ts       # Express Request augmentation (user, rawBody)
│   └── utils/
│       ├── app-error.ts       # Custom AppError class
│       └── validators.ts      # Shared UUID validation helper
├── package.json
└── tsconfig.json
```

---

## Setup & Running

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Create or update `.env` in the project root:

| Variable | Description | Example / Default |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://postgres:password@localhost:5432/postgres` |
| `PORT` | Server port | `5000` |
| `JWT_SECRET` | Secret key for signing JWTs | `your-strong-random-secret` |
| `CORS_ORIGIN` | Allowed frontend origin(s), comma-separated | `http://localhost:3000` |
| `CHAPA_SECRET_KEY` | Chapa API secret key | `CHASECK_TEST-...` |
| `CHAPA_WEBHOOK_SECRET` | Chapa webhook HMAC-SHA256 secret | `your-webhook-secret` |
| `APP_BASE_URL` | Public base URL of this API (for Chapa callbacks) | `http://localhost:5000` |

### 3. Scripts

```bash
# Development (hot reload with tsx)
npm run dev

# Build TypeScript to dist/
npm run build

# Run production build
npm start
```

---

## Authentication & Roles

Protected endpoints require a Bearer JWT token in the `Authorization` header:

```http
Authorization: Bearer <token>
```

Tokens expire after **7 days** and encode `{ id, email, role }`.

Supported user roles:
- `member` — default role on registration; manages own profile, applications, payments, and certificates.
- `finance` — views all applications and payments; confirms manual payments.
- `admin` — full access including application review, payment confirmation, certificate revocation, and events management.

---

## API Reference

Base URL: `http://localhost:5000/api`

### Health Check

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Returns `{ "status": "ok" }` |

---

### 1. Auth (`/api/auth`)

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Public | Register a new `member` account |
| `POST` | `/api/auth/login` | Public | Login with email (case-insensitive) & password |
| `GET` | `/api/auth/me` | Authenticated | Get current authenticated user's profile |
| `PATCH` | `/api/auth/me` | Authenticated | Update `full_name` and/or change password |

#### `POST /api/auth/register`
Request body:
```json
{
  "full_name": "Abebe Bikila",
  "email": "abebe@example.com",
  "password": "StrongPassword123"
}
```
Response (`201 Created`):
```json
{
  "token": "<jwt>",
  "user": {
    "id": "uuid",
    "email": "abebe@example.com",
    "full_name": "Abebe Bikila",
    "role": "member",
    "is_active": true,
    "created_at": "2026-12-14T18:00:00.000Z",
    "updated_at": "2026-12-14T18:00:00.000Z"
  }
}
```

#### `POST /api/auth/login`
Request body:
```json
{
  "email": "abebe@example.com",
  "password": "StrongPassword123"
}
```
Response (`200 OK`): `{ "token": "<jwt>", "user": { ... } }` (`password_hash` is never returned). Rejects deactivated accounts (`is_active = false`) with `403`.

#### `PATCH /api/auth/me`
Request body (provide `full_name`, password fields, or both):
```json
{
  "full_name": "Updated Name",
  "currentPassword": "StrongPassword123",
  "newPassword": "NewPassword456"
}
```

---

### 2. Memberships (`/api/memberships`)

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/memberships` | Public | List all active membership types ordered by `id` asc |

Response (`200 OK`):
```json
[
  {
    "id": "1",
    "category": "enterprise",
    "subcategory": "early-stage",
    "title": "Early-Stage Enterprises",
    "annual_fee": "3000",
    "currency": "ETB",
    "fee_note": "Proposed annual fee",
    "is_active": true
  }
]
```
> Note: `membership_types.id` is a PostgreSQL `BIGINT` and is serialized as a string in JSON responses.

---

### 3. Applications (`/api/applications`)

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `POST` | `/api/applications` | Authenticated | Submit a membership application (`multipart/form-data`) |
| `GET` | `/api/applications/me` | Authenticated | List current user's applications with relations |
| `GET` | `/api/applications` | `admin`, `finance` | List all applications (filterable) |
| `GET` | `/api/applications/:id` | Owner, `admin`, `finance` | Get single application with full relations |
| `PATCH` | `/api/applications/:id/review` | `admin` | Approve or reject an application (auto-waives student volunteer track) |
| `PATCH` | `/api/applications/:id/set-fee` | `admin`, `finance` | Assign a custom fee or immediate waiver for an approved application |
| `POST` | `/api/applications/:id/renew` | Owner, `admin`, `finance` | Create a pending annual renewal payment for an approved application |
| `DELETE` | `/api/applications/:id` | Owner (`pending` only) or `admin` | Delete an application and its uploaded documents |

#### `POST /api/applications`
Content-Type: `multipart/form-data` (max **5MB** per file)

Form fields:
- `membership_type_id` *(required)* — positive integer ID from `/api/memberships`
- `full_name` *(required)* — applicant full name
- `email` *(required)* — applicant email
- `phone` *(required)* — phone number
- `national_id` *(optional)* — national ID string
- `referral_source` *(optional)* — how applicant heard about SEE
- `membership_reasons` *(optional)* — JSON array string (e.g. `["Networking", "Funding"]`) or repeated field
- `details` *(optional)* — JSON object string (e.g. `{"companyName": "Green Ethio"}`)

Optional file fields (field name must match an allowed `doc_type`):
- `commercial_registration`
- `tin_document`
- `student_id_document`
- `enrollment_proof`
- `registration_document`

Uploaded files are stored in `uploads/applications/` and accessible at `/uploads/applications/<filename>`. Application and document rows are created atomically in a Prisma transaction; if validation or the DB write fails, uploaded files are automatically removed from disk.

#### `GET /api/applications` (Query Filters)
- `status`: `pending` | `approved` | `rejected`
- `category`: membership category (e.g., `enterprise`, `individual`, `institutional`, `founding-honorary`)
- `search`: case-insensitive match on `full_name` or `email`

#### `PATCH /api/applications/:id/review`
Request body:
```json
{
  "status": "approved"
}
```
or:
```json
{
  "status": "rejected",
  "rejection_reason": "Missing commercial registration document."
}
```
> When approved, the PostgreSQL `create_payment_on_approval` trigger automatically creates a `'pending'` payment (if the membership type has an `annual_fee`). If `membership_types.subcategory === 'student'` and `details.volunteerTrack === true`, that pending payment is automatically converted to `amount: 0`, `status: 'paid'`, `method: 'volunteer_waiver'` so PostgreSQL issues the certificate immediately. The endpoint re-fetches and returns the application including `payments[]` and `certificates`.

#### `PATCH /api/applications/:id/set-fee`
Assign a custom fee (e.g., for Founding/Honorary Members with `annual_fee = NULL`) or waive immediately:
```json
{
  "amount": 0,
  "waive_immediately": true,
  "note": "Board approved honorary waiver"
}
```
If `amount === 0` or `waive_immediately === true`, the payment is recorded as `status: "paid"`, `method: "fee_waiver"`, triggering immediate certificate issuance.

#### `POST /api/applications/:id/renew`
Creates a new `pending` renewal payment using `membership_types.annual_fee` for an approved application (returns `409 Conflict` if a pending payment already exists, or `400` if the membership type has a custom/null fee).

---

### 4. Payments (`/api/payments`)

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/payments/me` | Authenticated | List current user's payments with application & certificate |
| `GET` | `/api/payments` | `admin`, `finance` | List all payments (optional `status`, `method` filters) |
| `POST` | `/api/payments/:id/chapa/initialize` | Owner | Initialize a Chapa checkout session for a pending payment |
| `GET` | `/api/payments/chapa/verify/:tx_ref` | Owner, `admin`, `finance` | Verify a Chapa transaction and mark payment as `paid` |
| `POST` | `/api/payments/chapa/webhook` | Public (HMAC verified) | Receive & verify Chapa payment webhook callbacks |
| `PATCH` | `/api/payments/:id/confirm` | `admin`, `finance` | Manually confirm bank transfer / cash payments |

#### `POST /api/payments/:id/chapa/initialize`
Calls **Chapa API v2** (`POST https://api.chapa.global/v2/payments/hosted`) with `Idempotency-Key: <tx_ref>`, `merchant_reference`, and `customer: { email, first_name, last_name }`. Automatically omits `return_url` when not `https://` and omits `callback_url` when `APP_BASE_URL` is not `https://` or points to `localhost`/`127.0.0.1` (Chapa v2 rejects `http://` and `localhost` URLs).

Optional request body (`return_url` defaults to `${CORS_ORIGIN}/profile/payment-callback` and automatically appends `tx_ref` as a query parameter):
```json
{
  "return_url": "http://localhost:3000/profile/payment-callback"
}
```
Response (`200 OK`):
```json
{
  "checkout_url": "https://checkout.chapa.co/...",
  "tx_ref": "SEE-<payment_id_prefix>-<timestamp>"
}
```

#### `GET /api/payments/chapa/verify/:tx_ref` & `POST /api/payments/chapa/webhook`
- Webhook verifies the HMAC-SHA256 signature from `x-chapa-signature` or `chapa-signature` using `CHAPA_WEBHOOK_SECRET` and extracts either `merchant_reference` (Chapa v2) or `tx_ref` (Chapa v1).
- Both endpoints are **idempotent**: if the payment is already `'paid'`, they return `200` with the payment and `certificates` immediately without calling Chapa again.
- Otherwise, they verify the transaction directly with **Chapa API v2** (`GET https://api.chapa.global/v2/payments/:tx_ref/verify`), update the payment to `status: "paid"` and `method: "chapa"`, and re-fetch the payment so trigger-populated `paid_at`, `expires_at`, and `certificates` are returned.

#### `PATCH /api/payments/:id/confirm`
Request body:
```json
{
  "method": "bank_transfer",
  "reference": "CBE-TXN-987654321"
}
```
Updates `status` to `'paid'` and re-fetches the payment including the automatically generated `certificates` record.

---

### 5. Certificates (`/api/certificates`)

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/certificates/me` | Authenticated | List current user's enriched certificates ready for rendering |
| `GET` | `/api/certificates/:id` | Owner, `admin`, `finance` | Get a single enriched certificate by UUID |
| `GET` | `/api/certificates/verify/:code` | Public | Verify a certificate by its `verification_code` |
| `PATCH` | `/api/certificates/:id/revoke` | `admin` | Revoke an issued certificate |

> `GET /api/certificates/me` and `GET /api/certificates/:id` include computed template fields: `holder_name`, `membership_title`, `membership_category`, `certificate_number`, `issued_at`, `expires_at`, `verification_code`, `verification_url`, and `computed_status` (`valid` | `expired` | `revoked`).

#### `GET /api/certificates/verify/:code`
Calls PostgreSQL's `verify_certificate(code)` function.

Response (`200 OK`):
```json
{
  "holder_name": "Green Ethio Social Enterprise",
  "cert_number": "SEE-2026-000001",
  "issued_on": "2026-12-14T18:30:00.000Z",
  "valid_until": "2027-12-14T18:30:00.000Z",
  "result": "valid"
}
```
Returns `404 Not Found` if no matching certificate exists. Possible `result` values: `valid`, `expired`, `revoked`.

#### `PATCH /api/certificates/:id/revoke`
Request body:
```json
{
  "revoked_reason": "Membership terminated per board resolution."
}
```

---

### 6. Events (`/api/events`)

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/events` | Public | List all events ordered by `event_date` asc |
| `GET` | `/api/events/:id` | Public | Get a single event by UUID |
| `POST` | `/api/events` | `admin` | Create an event |
| `PATCH` | `/api/events/:id` | `admin` | Update an event |
| `DELETE` | `/api/events/:id` | `admin` | Delete an event |

#### `POST /api/events`
Request body:
```json
{
  "event_name": "SEE Annual Social Enterprise Summit",
  "description": "Networking and policy dialogue for Ethiopian social enterprises.",
  "image_url": "https://example.com/banner.jpg",
  "registration_url": "https://example.com/register",
  "organization_name": "Social Enterprise Ethiopia",
  "event_date": "2027-03-15"
}
```

---

### 7. Admin User Management (`/api/users`)

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/users` | `admin` | List users with `_count.applications` (supports `?role=` & `?search=`) |
| `PATCH` | `/api/users/:id` | `admin` | Update `role` and/or `is_active` (blocks self-demotion & self-deactivation) |

---

### 8. Admin & Finance Analytics

| Method | Endpoint | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/admin/stats` | `admin`, `finance` | Totals for users, applications (by status & category), certificates, and 5 recent applications |
| `GET` | `/api/finance/summary` | `admin`, `finance` | `totalRevenue`, `pendingAmount`, status counts, `revenueByMethod`, `monthlyRevenue`, and 10 recent transactions |

---

## Error Handling

All errors return a consistent JSON structure:

```json
{
  "error": "Validation failed",
  "details": [
    { "path": "email", "message": "Invalid email address" }
  ]
}
```

| Status | Meaning |
| --- | --- |
| `400` | Validation error (Zod), Multer file limit/field error, invalid UUID, or PostgreSQL trigger/check violation |
| `401` | Missing, invalid, or expired JWT (or invalid Chapa webhook signature) |
| `403` | Authenticated user lacks required role or resource ownership |
| `404` | Resource or route not found |
| `409` | Unique constraint conflict (e.g., duplicate email or already paid payment) |
| `502` | Upstream Chapa API error |
| `500` | Unexpected internal server error |
