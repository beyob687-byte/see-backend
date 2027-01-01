# Social Enterprise Ethiopia (SEE) — Backend Integration Guide

Complete reference for integrating a frontend web/mobile app (or Postman/QA suite) with the **SEE Membership Management Backend API**.

- **Stack:** Node.js (ESM) · Express 5 · TypeScript · Prisma 7 · PostgreSQL · Chapa API v2 · Resend Email API
- **Default Base URL:** `http://localhost:5000/api`
- **Uploaded Files Base URL:** `http://localhost:5000/uploads/...`

---

## 1. Quick Start & Environment Variables

### Running Locally

```bash
npm install
npm run dev        # Hot-reload dev server (tsx watch src/server.ts)
npm run build      # Compile TypeScript -> dist/src/
npm start          # Run production build (node dist/src/server.js)
```

### Required & Optional `.env` Variables

| Variable | Required | Default / Example | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | `postgresql://...` | PostgreSQL connection string |
| `JWT_SECRET` | Yes | strong random string | Signs 7-day Bearer JWTs |
| `PORT` | No | `5000` | HTTP port |
| `CORS_ORIGIN` | No | `http://localhost:3000` | Allowed frontend origin(s), comma-separated |
| `FRONTEND_URL` | No | First origin in `CORS_ORIGIN` | Base URL used for links in notification emails |
| `APP_BASE_URL` | No | `https://api.yourdomain.com` | Public HTTPS API URL for Chapa `callback_url` webhooks |
| `CHAPA_SECRET_KEY` | For Chapa | `CHASECK_...` | Chapa v2 API Bearer secret key (backend only) |
| `CHAPA_WEBHOOK_SECRET` | For Webhooks | secret string | HMAC-SHA256 secret for verifying Chapa webhooks |
| `RESEND_API_KEY` | For Emails | `re_...` | Resend API key (if unset, emails are skipped gracefully while in-app notifications still work) |
| `EMAIL_FROM` | No | `Social Enterprise Ethiopia <onboarding@resend.dev>` | Verified sender address in Resend |
| `EMAIL_REPLY_TO` | No | `support@socialenterpriseethiopia.org` | Optional reply-to address |
| `EMAIL_ENABLED` | No | `true` | Set to `false` to disable outbound emails |

> **Security Rule:** Keep `JWT_SECRET`, `CHAPA_SECRET_KEY`, `CHAPA_WEBHOOK_SECRET`, and `RESEND_API_KEY` strictly on the backend. Never expose them in frontend bundles.

---

## 2. Authentication, Roles & Headers

### Auth Header
Send the JWT returned by `/api/auth/login`, `/api/auth/register`, or `/api/applications/apply` on every protected request:

```http
Authorization: Bearer <jwt_token>
```

- **Token Payload:** `{ id, email, role }`
- **Expiration:** 7 days
- **Roles:**
  - `member` — default role; manages own profile, applications, payments, notifications, and certificates.
  - `finance` — views all applications and payments; assigns custom fees; confirms manual payments; views analytics.
  - `admin` — full access including application review, user role/status management, certificate revocation, events CRUD, and sending announcements.

### Serialization Notes
- **IDs:** Most entities use UUIDs. `membership_types.id` is a PostgreSQL `BIGINT` serialized as a **string** (e.g. `"1"`).
- **Monetary amounts:** `payments.amount` and `membership_types.annual_fee` are PostgreSQL `DECIMAL(12,2)` values serialized as **strings** in ETB (Birr), e.g. `"3000"` or `"3000.00"`. Parse with `Number(amount)` for display.
- **CORS:** `credentials: true` is enabled; configure `CORS_ORIGIN` with your exact frontend origin(s) (comma-separated for multiple).

---

## 3. Core End-to-End Integration Flows

### Flow A: New Member Application → Admin Approval → Chapa Payment → Certificate

1. **Fetch membership tiers:** `GET /api/memberships` → let the user pick a `membership_type_id`.
2. **Submit application + create account in one step:** `POST /api/applications/apply` (`multipart/form-data`)
   - Creates the user account, creates a **`pending`** application (with **no** payment yet), sends an `application_submitted` in-app + email notification, and returns `{ token, user, application }`.
   - Save `token` and show a "Pending Admin Review" status (redirect to `/profile`, **not** Chapa).
   - *(Already logged-in members call `POST /api/applications` instead with their Bearer token.)*
3. **Admin reviews and approves:** `PATCH /api/applications/:id/review` with `{ "status": "approved" }`
   - PostgreSQL's `trg_create_payment_on_approval` trigger automatically creates the `pending` payment (for tiers with a non-null `annual_fee`).
   - Backend sends an `application_approved` in-app + email notification inviting the member to pay.
4. **Member initializes Chapa checkout (only after approval):** `POST /api/payments/:paymentId/chapa/initialize`
   - Optional body: `{ "return_url": "https://your-frontend.com/profile/payment-callback" }`.
   - Returns `{ checkout_url, tx_ref, chapa_reference? }`.
   - Save `tx_ref` (e.g. `localStorage`) and redirect the user to `checkout_url`.
5. **Verify payment on return:**
   - When Chapa redirects back to `/profile/payment-callback?tx_ref=...`, **never mark the payment paid on the frontend alone**.
   - Call `GET /api/payments/chapa/verify/:tx_ref` with the user's Bearer token.
   - Backend verifies status, `merchant_reference`, currency, and amount (accounting for Chapa's `service_fee`) server-side with Chapa API v2, atomically marks the payment `paid`, auto-generates the membership certificate via PostgreSQL trigger, and sends `payment_verified` + `certificate_issued` notifications (in-app + email).
   - Safe to call multiple times (idempotent).
6. **Display certificate & notifications:**
   - Fetch enriched certificates via `GET /api/certificates/me`.
   - Fetch notifications via `GET /api/notifications` and unread badge via `GET /api/notifications/unread-count`.

---

## 4. Complete API Reference

### Health Check

#### `GET /api/health` *(Public)*
Returns `200 OK`:
```json
{ "status": "ok" }
```

---

### 4.1 Auth (`/api/auth`)

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Public | Register a new `member` account (triggers `registration_completed` notification + email) |
| `POST` | `/api/auth/login` | Public | Authenticate with email & password |
| `GET` | `/api/auth/me` | Authenticated | Get logged-in user profile |
| `PATCH` | `/api/auth/me` | Authenticated | Update `full_name` and/or change password |

#### `POST /api/auth/register`
```json
{
  "full_name": "Abebe Bikila",
  "email": "abebe@example.com",
  "password": "Password123"
}
```
- `full_name`: min 2, max 200 chars
- `password`: min 6, max 128 chars
- Response `201 Created`:
```json
{
  "token": "<jwt>",
  "user": {
    "id": "uuid",
    "email": "abebe@example.com",
    "full_name": "Abebe Bikila",
    "role": "member",
    "is_active": true,
    "created_at": "2026-12-27T08:00:00.000Z",
    "updated_at": "2026-12-27T08:00:00.000Z"
  }
}
```

#### `POST /api/auth/login`
```json
{
  "email": "abebe@example.com",
  "password": "Password123"
}
```
- Response `200 OK`: `{ "token": "<jwt>", "user": { ... } }`
- Returns `401` on invalid credentials, `403` if `is_active === false`.

#### `GET /api/auth/me`
- Response `200 OK`: `{ "user": { ... } }`

#### `PATCH /api/auth/me`
```json
{
  "full_name": "Updated Name",
  "currentPassword": "Password123",
  "newPassword": "NewPassword456"
}
```
- Provide `full_name`, password fields (`currentPassword` + `newPassword`), or both.
- Response `200 OK`: `{ "user": { ... } }`

---

### 4.2 Memberships (`/api/memberships`)

#### `GET /api/memberships` *(Public)*
Lists all active membership tiers ordered by `id asc`.

Response `200 OK`:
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
> Note: Founding & Honorary tiers have `annual_fee: null` (custom fee or waiver assigned later via `/api/applications/:id/set-fee`).

---

### 4.3 Applications (`/api/applications`)

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `POST` | `/api/applications/apply` | Public | Create user account + submit application (`multipart/form-data`) |
| `POST` | `/api/applications` | Authenticated | Submit application for logged-in user (`multipart/form-data`) |
| `GET` | `/api/applications/me` | Authenticated | List current user's applications (with `membership_types`, `documents`, `payments.certificates`) |
| `GET` | `/api/applications` | `admin`, `finance` | List all applications (`?status=`, `?category=`, `?search=`) |
| `GET` | `/api/applications/:id` | Owner, `admin`, `finance` | Get full application detail (includes applicant & reviewer user objects) |
| `PATCH` | `/api/applications/:id/review` | `admin` | Approve or reject an application |
| `PATCH` | `/api/applications/:id/set-fee` | `admin`, `finance` | Assign a custom fee or waive immediately for an approved application |
| `POST` | `/api/applications/:id/renew` | Owner, `admin`, `finance` | Create a new `pending` annual renewal payment |
| `DELETE` | `/api/applications/:id` | Owner (`pending` only) or `admin` | Delete application and uploaded files |

#### `POST /api/applications/apply` & `POST /api/applications`
Send as `multipart/form-data` (do **not** manually set `Content-Type` header when using `FormData` in the browser):

| Field | Required | Notes |
| --- | --- | --- |
| `membership_type_id` | Yes | Positive integer string (e.g. `"1"`) |
| `full_name` | Yes | Min 2, max 200 chars |
| `email` | Yes | Valid email |
| `phone` | Yes | Min 5, max 50 chars |
| `password` | Only on `/apply` | Min 6, max 128 chars |
| `national_id` | No | Max 100 chars |
| `referral_source` | No | Max 200 chars |
| `membership_reasons` | No | JSON array string (e.g. `'["Networking","Funding"]'`) or repeated form fields |
| `details` | No | JSON object string (e.g. `'{"companyName":"Green Ethio","volunteerTrack":false}'`) |

**Allowed File Fields** (max **5 MB** per file, up to 5 files per field):
- `commercial_registration`
- `tin_document`
- `student_id_document`
- `enrollment_proof`
- `registration_document`

- `POST /api/applications/apply` returns `201 Created`: `{ "token", "user", "application" }`.
- `POST /api/applications` returns `201 Created`: `Application`.
- Uploaded files are served statically at `${API_HOST}${doc.storage_path}` (e.g. `http://localhost:5000/uploads/applications/<filename>`).

#### `PATCH /api/applications/:id/review` *(admin)*
```json
{
  "status": "approved"
}
```
or:
```json
{
  "status": "rejected",
  "rejection_reason": "Commercial registration document is unclear."
}
```
- Triggers `application_approved` or `application_rejected` notification + email to the applicant.
- If `membership_types.subcategory === "student"` and `details.volunteerTrack === true`, automatically waives the fee (`status: "paid"`, `amount: 0`), issues the certificate, and sends `certificate_issued` notification + email.

#### `PATCH /api/applications/:id/set-fee` *(admin, finance)*
```json
{
  "amount": 5000,
  "waive_immediately": false,
  "note": "Custom institutional rate"
}
```
- If `amount === 0` or `waive_immediately === true`: marks paid (`fee_waiver`), issues certificate, sends `payment_verified` + `certificate_issued`.
- Otherwise: creates a `pending` payment and sends `payment_initiated` notification + email.

#### `POST /api/applications/:id/renew` *(owner, admin, finance)*
- No request body required.
- Creates a new `pending` payment using `membership_types.annual_fee`, sends `membership_renewed` notification + email, and returns `201 Created` with the new `Payment` object (`409` if a pending payment already exists).

---

### 4.4 Payments & Chapa v2 (`/api/payments`)

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/payments/me` | Authenticated | List current user's payments (with `applications.membership_types`, `certificates`) |
| `GET` | `/api/payments` | `admin`, `finance` | List all payments (`?status=pending\|paid\|failed`, `?method=chapa`) |
| `POST` | `/api/payments/:id/chapa/initialize` | Payment owner only | Create Chapa v2 hosted checkout session |
| `GET` | `/api/payments/chapa/verify/:tx_ref` | Owner, `admin`, `finance` | Server-side Chapa v2 verification & payment completion |
| `POST` | `/api/payments/chapa/webhook` | Public (HMAC-SHA256 verified) | Chapa server-to-server webhook callback |
| `PATCH` | `/api/payments/:id/confirm` | `admin`, `finance` | Manually confirm bank transfer / cash payment |

#### `POST /api/payments/:id/chapa/initialize`
Optional body:
```json
{
  "return_url": "https://your-frontend.com/profile/payment-callback"
}
```
Response `200 OK`:
```json
{
  "checkout_url": "https://checkout.chapa.co/checkout/payment/...",
  "tx_ref": "SEE-my44szth-e98e",
  "chapa_reference": "HCFDIhRQVRkl"
}
```
- Note: Chapa v2 rejects non-HTTPS `return_url`s (e.g. `http://localhost:3000`); the backend automatically omits `return_url` when not `https://` so local testing still generates a valid checkout URL.
- Triggers `payment_initiated` notification + email.

#### `GET /api/payments/chapa/verify/:tx_ref`
Response `200 OK`:
```json
{
  "verified": true,
  "payment": {
    "id": "uuid",
    "application_id": "uuid",
    "amount": "3000",
    "currency": "ETB",
    "status": "paid",
    "method": "chapa",
    "reference": "SEE-my44szth-e98e",
    "paid_at": "2026-12-27T08:15:00.000Z",
    "expires_at": "2027-12-27T08:15:00.000Z",
    "applications": { "...": "..." },
    "certificates": {
      "id": "uuid",
      "certificate_number": "SEE-2026-000001",
      "verification_code": "32-char-hex",
      "status": "valid"
    }
  }
}
```
- **Chapa v2 validation performed server-side:**
  - Verifies `data.status` is paid (`SUCCESS`).
  - Verifies `data.merchant_reference === tx_ref`.
  - Verifies `data.currency` matches `payment.currency`.
  - Compares integer cents strictly, accounting for Chapa's `data.service_fee` (`amount - service_fee === expectedCents` in customer-pays-fee mode, or `amount === expectedCents` in merchant-pays-fee mode).
- **Idempotent & Race-Safe:** Repeating calls returns `200 { verified: true, payment }` without duplicate updates, certificates, or notifications.
- On verified transition `pending → paid`, triggers `payment_verified` and `certificate_issued` notifications + emails.

#### `PATCH /api/payments/:id/confirm` *(admin, finance)*
```json
{
  "method": "bank_transfer",
  "reference": "CBE-TXN-987654321"
}
```
- Response `200 OK`: updated `Payment` with `certificates`. Triggers `payment_verified` + `certificate_issued` to the member.

---

### 4.5 Notifications (`/api/notifications`)

Unified persistent in-app notifications backed by PostgreSQL + transactional emails via Resend.

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/notifications` | Authenticated | List current user's notifications |
| `GET` | `/api/notifications/unread-count` | Authenticated | Get unread notification count |
| `PATCH` | `/api/notifications/:id/read` | Authenticated (owner) | Mark one notification as read |
| `PATCH` | `/api/notifications/:id/unread` | Authenticated (owner) | Mark one notification as unread |
| `PATCH` | `/api/notifications/read-all` | Authenticated | Mark all unread notifications as read |
| `POST` | `/api/notifications/announcements` | `admin` | Send announcement (in-app + email) to active users |

#### `GET /api/notifications`
Query params:
- `unreadOnly`: `"true" | "false"` (optional)
- `type`: one of the notification types below (optional)
- `limit`: `1..100` (default `20`)
- `offset`: `>= 0` (default `0`)

Response `200 OK`:
```json
{
  "notifications": [
    {
      "id": "uuid",
      "user_id": "uuid",
      "type": "payment_verified",
      "title": "Payment Verified Successfully",
      "message": "Your payment of 3000 ETB for Early-Stage Enterprises membership has been verified and confirmed.",
      "link": "/profile",
      "metadata": {
        "applicationId": "uuid",
        "paymentId": "uuid",
        "amount": "3000",
        "currency": "ETB",
        "paymentMethod": "chapa",
        "reference": "SEE-my44szth-e98e",
        "membershipTitle": "Early-Stage Enterprises",
        "expiresAt": "2027-12-27T08:15:00.000Z"
      },
      "dedupe_key": "payment_verified:uuid",
      "is_read": false,
      "read_at": null,
      "email_status": "sent",
      "email_sent_at": "2026-12-27T08:15:01.000Z",
      "email_error": null,
      "created_at": "2026-12-27T08:15:00.500Z"
    }
  ],
  "unreadCount": 3,
  "total": 12,
  "limit": 20,
  "offset": 0
}
```

#### Supported Notification `type` Values
- `registration_completed`
- `application_submitted`
- `application_approved`
- `application_rejected`
- `payment_initiated`
- `payment_verified`
- `payment_failed`
- `membership_renewed`
- `certificate_issued`
- `certificate_revoked`
- `admin_announcement`

#### `GET /api/notifications/unread-count`
Response `200 OK`:
```json
{ "unreadCount": 3 }
```

#### `PATCH /api/notifications/read-all`
Response `200 OK`:
```json
{ "updatedCount": 3 }
```

#### `POST /api/notifications/announcements` *(admin)*
```json
{
  "title": "Annual General Assembly 2027",
  "message": "Please join our upcoming assembly in Addis Ababa.",
  "link": "/events",
  "targetRole": "member",
  "sendEmail": true,
  "idempotencyKey": "aga-2027-invite"
}
```
- `targetRole`: `"all"` (default) | `"member"` | `"finance"` | `"admin"`
- `userIds`: optional array of specific user UUIDs (overrides `targetRole`)
- `idempotencyKey`: optional deduplication key (prevents accidental duplicate broadcasts)
- Response `201 Created`:
```json
{
  "announcementId": "aga-2027-invite",
  "totalRecipients": 42,
  "notificationsCreated": 42,
  "duplicatesSkipped": 0,
  "emailsSent": 42,
  "emailsFailed": 0,
  "emailsSkipped": 0
}
```

---

### 4.6 Certificates (`/api/certificates`)

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/certificates/me` | Authenticated | List current user's enriched certificates |
| `GET` | `/api/certificates/:id` | Owner, `admin`, `finance` | Get a single enriched certificate |
| `GET` | `/api/certificates/verify/:code` | Public | Public certificate / QR verification by `verification_code` |
| `PATCH` | `/api/certificates/:id/revoke` | `admin` | Revoke a certificate (triggers `certificate_revoked` notification + email) |

#### Enriched Certificate Fields (`GET /me` and `GET /:id`)
Includes computed display fields ready for certificate rendering:
- `holder_name` (from `details.companyName || institutionName || organizationName || nomineeName || application.full_name`)
- `membership_title`, `membership_category`
- `certificate_number` (e.g. `SEE-2026-000001`)
- `issued_at`, `expires_at`
- `verification_code`, `verification_url` (`${CORS_ORIGIN}/?verify=${verification_code}`)
- `computed_status`: `"valid" | "expired" | "revoked"`

#### `GET /api/certificates/verify/:code` *(Public)*
Response `200 OK`:
```json
{
  "holder_name": "Green Ethio Social Enterprise",
  "cert_number": "SEE-2026-000001",
  "issued_on": "2026-12-27T08:15:00.000Z",
  "valid_until": "2027-12-27T08:15:00.000Z",
  "result": "valid"
}
```
Possible `result` values: `"valid"`, `"expired"`, `"revoked"`. Returns `404` if not found.

#### `PATCH /api/certificates/:id/revoke` *(admin)*
```json
{
  "revoked_reason": "Membership terminated per board resolution."
}
```

---

### 4.7 Events (`/api/events`)

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/events` | Public | List events ordered by `event_date asc`, `created_at desc` |
| `GET` | `/api/events/:id` | Public | Get event by UUID |
| `POST` | `/api/events` | `admin` | Create event |
| `PATCH` | `/api/events/:id` | `admin` | Update event (partial) |
| `DELETE` | `/api/events/:id` | `admin` | Delete event |

Request body (`POST` / `PATCH`):
```json
{
  "event_name": "SEE Annual Summit",
  "description": "Networking and policy dialogue.",
  "image_url": "https://example.com/banner.jpg",
  "registration_url": "https://example.com/register",
  "organization_name": "Social Enterprise Ethiopia",
  "event_date": "2027-03-15"
}
```

---

### 4.8 Users (`/api/users`) *(admin only)*

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/users` | `admin` | List users with `_count.applications` (`?role=member\|admin\|finance`, `?search=`) |
| `PATCH` | `/api/users/:id` | `admin` | Update `role` and/or `is_active` (blocks self-demotion and self-deactivation) |

---

### 4.9 Analytics (`/api/admin/stats` & `/api/finance/summary`)

| Method | Path | Access | Key Response Fields |
| --- | --- | --- | --- |
| `GET` | `/api/admin/stats` | `admin`, `finance` | `users { total, active }`, `applications { total, pending, approved, rejected, byCategory[] }`, `certificates { total, valid, revoked }`, `recentApplications[]` |
| `GET` | `/api/finance/summary` | `admin`, `finance` | `totalRevenue`, `pendingAmount`, `paidCount`, `pendingCount`, `failedCount`, `revenueByMethod[]`, `monthlyRevenue[]`, `recentTransactions[]` |

---

## 5. Error Format & Status Codes

All errors return a consistent JSON shape:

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
| `400` | Zod validation error, file > 5MB, invalid UUID, Chapa verification failure, or DB constraint/trigger rejection |
| `401` | Missing/invalid/expired JWT, or invalid Chapa webhook signature |
| `403` | Authenticated user lacks required role or resource ownership (or account deactivated) |
| `404` | Resource or route not found |
| `409` | Conflict (duplicate email, already-paid payment, existing pending payment) |
| `502` | Upstream Chapa API error |
| `500` | Unexpected server error |

---

## 6. Frontend Integration Helper (TypeScript)

```ts
const API_BASE = import.meta.env.VITE_API_URL ?? "http://localhost:5000/api";

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = localStorage.getItem("see_token");
  const isFormData = options.body instanceof FormData;

  const headers: Record<string, string> = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers as Record<string, string>),
  };

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

// Example: Chapa payment flow
export async function startChapaCheckout(paymentId: string) {
  const { checkout_url, tx_ref } = await apiRequest<{
    checkout_url: string;
    tx_ref: string;
  }>(`/payments/${paymentId}/chapa/initialize`, {
    method: "POST",
    body: JSON.stringify({
      return_url: `${window.location.origin}/profile/payment-callback`,
    }),
  });
  localStorage.setItem("pending_tx_ref", tx_ref);
  window.location.href = checkout_url;
}

export async function verifyChapaReturn(txRef: string) {
  return apiRequest<{ verified: boolean; payment: unknown }>(
    `/payments/chapa/verify/${encodeURIComponent(txRef)}`
  );
}

// Example: Notifications bell & actions
export const notificationsApi = {
  list: (params = "?limit=20&offset=0") => apiRequest(`/notifications${params}`),
  unreadCount: () => apiRequest<{ unreadCount: number }>("/notifications/unread-count"),
  markRead: (id: string) => apiRequest(`/notifications/${id}/read`, { method: "PATCH" }),
  markUnread: (id: string) => apiRequest(`/notifications/${id}/unread`, { method: "PATCH" }),
  markAllRead: () =>
    apiRequest<{ updatedCount: number }>("/notifications/read-all", { method: "PATCH" }),
};
```

---

## 7. Integration Checklist & Important Caveats

1. **Never run destructive Prisma commands:** Do **not** run `prisma migrate reset`, `prisma migrate dev`, or `prisma db push` — the PostgreSQL database contains custom triggers (`create_payment_on_approval`, `set_payment_dates`, `issue_certificate_on_payment`), sequences (`certificate_number_seq`), and functions (`verify_certificate`).
2. **Never trust client redirect status for payments:** Always call `GET /api/payments/chapa/verify/:tx_ref` after Chapa redirects back.
3. **Handle `401` globally:** If any protected call returns `401`, clear the stored JWT and redirect to login.
4. **Notification polling:** Poll `GET /api/notifications/unread-count` periodically (e.g. every 30–60s) and re-fetch `GET /api/notifications` when opening the notification drawer or right after completing a payment/application action.
5. **Email delivery is non-blocking:** Even if Resend is unconfigured or temporarily down, all API calls succeed and persist the in-app notification with `email_status` (`sent`, `skipped`, or `failed`).
