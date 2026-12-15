import crypto from "node:crypto";
import type { Request, Response } from "express";
import type { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import { parseUuidParam } from "../../utils/validators.js";
import {
  confirmPaymentSchema,
  initializeChapaSchema,
  listPaymentsQuerySchema,
} from "./payments.schema.js";

const CHAPA_V2_BASE_URL = "https://api.chapa.global/v2";

const PAYMENT_INCLUDE = {
  applications: {
    include: {
      membership_types: true,
    },
  },
  certificates: true,
} as const;

interface ChapaV2InitResponse {
  status?: string;
  message?: unknown;
  checkout_url?: string;
  payment_url?: string;
  reference?: string;
  chapa_reference?: string;
  id?: string;
  data?: {
    checkout_url?: string;
    payment_url?: string;
    reference?: string;
    chapa_reference?: string;
    merchant_reference?: string;
    id?: string;
  };
}

interface ChapaV2VerifyResponse {
  status?: string;
  message?: unknown;
  reference?: string;
  merchant_reference?: string;
  amount?: string | number;
  currency?: string;
  data?: {
    status?: string;
    tx_ref?: string;
    reference?: string;
    merchant_reference?: string;
    amount?: string | number;
    currency?: string;
  };
}

function getChapaSecretKey(): string {
  const key = process.env.CHAPA_SECRET_KEY;
  if (!key) {
    throw new AppError(500, "CHAPA_SECRET_KEY is not configured");
  }
  return key;
}

function isLocalhostUrl(urlStr: string): boolean {
  const lower = urlStr.toLowerCase();
  return lower.includes("localhost") || lower.includes("127.0.0.1");
}

function safeCompareHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a.trim().toLowerCase(), "utf8");
  const bufB = Buffer.from(b.trim().toLowerCase(), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyChapaWebhookSignature(req: Request): boolean {
  const webhookSecret = process.env.CHAPA_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new AppError(500, "CHAPA_WEBHOOK_SECRET is not configured");
  }

  const xChapaSig = req.headers["x-chapa-signature"];
  const chapaSig = req.headers["chapa-signature"];
  const xSigStr = typeof xChapaSig === "string" ? xChapaSig : undefined;
  const sigStr = typeof chapaSig === "string" ? chapaSig : undefined;

  if (!xSigStr && !sigStr) {
    return false;
  }

  const rawPayload = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), "utf8");
  const payloadHash = crypto.createHmac("sha256", webhookSecret).update(rawPayload).digest("hex");
  const secretHash = crypto.createHmac("sha256", webhookSecret).update(webhookSecret).digest("hex");

  if (xSigStr && safeCompareHex(xSigStr, payloadHash)) {
    return true;
  }

  if (sigStr && (safeCompareHex(sigStr, payloadHash) || safeCompareHex(sigStr, secretHash))) {
    return true;
  }

  return false;
}

function isChapaV2PaymentPaid(result: ChapaV2VerifyResponse): boolean {
  const paidStatuses = new Set(["success", "succeeded", "paid", "completed"]);

  const innerStatus =
    typeof result.data?.status === "string" ? result.data.status.trim().toLowerCase() : undefined;
  if (innerStatus) {
    return paidStatuses.has(innerStatus);
  }

  const topStatus =
    typeof result.status === "string" ? result.status.trim().toLowerCase() : undefined;
  if (topStatus) {
    return paidStatuses.has(topStatus);
  }

  return false;
}

function isChapaV2AmountMatch(result: ChapaV2VerifyResponse, expectedEtbAmount: number): boolean {
  const rawReturned = result.data?.amount ?? result.amount;
  if (rawReturned === undefined || rawReturned === null || rawReturned === "") {
    return false;
  }

  const returnedAmount = Number(rawReturned);
  if (Number.isNaN(returnedAmount)) {
    return false;
  }

  const expectedCents = Math.round(expectedEtbAmount * 100);
  return (
    Math.abs(returnedAmount - expectedCents) < 0.01 ||
    Math.abs(returnedAmount - expectedEtbAmount) < 0.01
  );
}

function generateChapaMerchantReference(): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(2).toString("hex");
  return `SEE-${ts}-${rand}`.slice(0, 20);
}

function extractWebhookReference(body: Record<string, unknown>): string {
  const nested =
    body.data && typeof body.data === "object" && !Array.isArray(body.data)
      ? (body.data as Record<string, unknown>)
      : undefined;

  const candidates = [
    body.merchant_reference,
    nested?.merchant_reference,
    body.tx_ref,
    body.trx_ref,
    nested?.tx_ref,
    nested?.trx_ref,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }

  return "";
}

async function verifyTransactionWithChapaV2(txRef: string): Promise<ChapaV2VerifyResponse> {
  const chapaSecret = getChapaSecretKey();
  const response = await fetch(
    `${CHAPA_V2_BASE_URL}/payments/${encodeURIComponent(txRef)}/verify`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${chapaSecret}`,
      },
    }
  );

  const data = (await response.json().catch(() => ({}))) as ChapaV2VerifyResponse;
  if (!response.ok) {
    throw new AppError(502, "Failed to verify transaction with Chapa v2", data);
  }
  return data;
}

export async function listMyPayments(req: Request, res: Response): Promise<void> {
  const userId = req.user!.id;

  const payments = await prisma.payments.findMany({
    where: {
      applications: {
        user_id: userId,
      },
    },
    include: PAYMENT_INCLUDE,
    orderBy: { created_at: "desc" },
  });

  res.status(200).json(payments);
}

export async function listAllPayments(req: Request, res: Response): Promise<void> {
  const { status, method } = listPaymentsQuerySchema.parse(req.query);

  const where: Prisma.paymentsWhereInput = {};
  if (status) {
    where.status = status;
  }
  if (method) {
    where.method = { equals: method, mode: "insensitive" };
  }

  const payments = await prisma.payments.findMany({
    where,
    include: PAYMENT_INCLUDE,
    orderBy: { created_at: "desc" },
  });

  res.status(200).json(payments);
}

export async function initializeChapaPayment(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "payment id");
  const { return_url: customReturnUrl } = initializeChapaSchema.parse(req.body ?? {});

  const payment = await prisma.payments.findUnique({
    where: { id },
    include: { applications: true },
  });

  if (!payment) {
    throw new AppError(404, "Payment not found");
  }

  if (payment.applications.user_id !== req.user!.id) {
    throw new AppError(403, "Forbidden: you can only initialize your own payment");
  }

  if (payment.status !== "pending") {
    throw new AppError(400, `Cannot initialize payment with status '${payment.status}'`);
  }

  const chapaSecret = getChapaSecretKey();
  const amountInCents = Math.round(Number(payment.amount) * 100);
  if (amountInCents < 100) {
    throw new AppError(400, "Payment amount is below Chapa v2 minimum (100 cents / 1 ETB)");
  }

  // Chapa v2 enforces a maximum length of 20 characters for merchant_reference
  const tx_ref = generateChapaMerchantReference();

  const rawFullName = payment.applications.full_name.trim();
  const nameParts = rawFullName ? rawFullName.split(/\s+/) : [];
  const first_name = nameParts[0] || "Member";
  const last_name = nameParts.slice(1).join(" ") || first_name;

  const rawEmail = payment.applications.email?.trim() || "";
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)
    ? rawEmail
    : "member@socialenterpriseethiopia.org";

  const appBaseUrl = (process.env.APP_BASE_URL || "").trim().replace(/\/$/, "");
  const primaryOrigin = (process.env.CORS_ORIGIN || "http://localhost:3000")
    .split(",")[0]
    .trim()
    .replace(/\/$/, "");

  const baseReturnUrl = customReturnUrl ?? `${primaryOrigin}/profile/payment-callback`;
  const returnUrlObj = new URL(baseReturnUrl);
  returnUrlObj.searchParams.set("tx_ref", tx_ref);
  const return_url = returnUrlObj.toString();

  const payload: Record<string, unknown> = {
    amount: amountInCents,
    currency: payment.currency || "ETB",
    merchant_reference: tx_ref,
    customer: {
      email,
      first_name,
      last_name,
    },
  };

  // Chapa v2 requires https:// for return_url and rejects localhost/http callback URLs
  if (return_url.startsWith("https://")) {
    payload.return_url = return_url;
  }

  if (appBaseUrl && appBaseUrl.toLowerCase().startsWith("https://") && !isLocalhostUrl(appBaseUrl)) {
    payload.callback_url = `${appBaseUrl}/api/payments/chapa/webhook`;
  }

  const chapaRes = await fetch(`${CHAPA_V2_BASE_URL}/payments/hosted`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${chapaSecret}`,
      "Content-Type": "application/json",
      "Idempotency-Key": tx_ref,
    },
    body: JSON.stringify(payload),
  });

  const chapaData = (await chapaRes.json().catch(() => ({}))) as ChapaV2InitResponse;
  const checkout_url =
    chapaData.data?.checkout_url ??
    chapaData.checkout_url ??
    chapaData.data?.payment_url ??
    chapaData.payment_url;

  if (!chapaRes.ok || !checkout_url) {
    throw new AppError(502, "Failed to initialize Chapa v2 hosted payment", chapaData);
  }

  const checkoutUrlSegment = checkout_url.split("?")[0].split("/").filter(Boolean).pop();
  const chapa_reference =
    chapaData.data?.chapa_reference ??
    chapaData.data?.reference ??
    chapaData.chapa_reference ??
    chapaData.reference ??
    chapaData.data?.id ??
    chapaData.id ??
    checkoutUrlSegment;

  await prisma.payments.update({
    where: { id: payment.id },
    data: {
      reference: tx_ref,
    },
  });

  res.status(200).json({
    checkout_url,
    tx_ref,
    ...(chapa_reference ? { chapa_reference } : {}),
  });
}

export async function verifyChapaPayment(req: Request, res: Response): Promise<void> {
  const txRef = typeof req.params.tx_ref === "string" ? req.params.tx_ref.trim() : "";
  if (!txRef) {
    throw new AppError(400, "tx_ref is required");
  }

  const payment = await prisma.payments.findFirst({
    where: { reference: txRef },
    include: PAYMENT_INCLUDE,
  });

  if (!payment) {
    throw new AppError(404, "Payment not found for the given transaction reference");
  }

  const isPrivileged = req.user!.role === "admin" || req.user!.role === "finance";
  if (!isPrivileged && payment.applications.user_id !== req.user!.id) {
    throw new AppError(403, "Forbidden: you do not have access to this payment");
  }

  // Idempotent: if already paid, return immediately with certificates
  if (payment.status === "paid") {
    res.status(200).json({ verified: true, payment });
    return;
  }

  const chapaResult = await verifyTransactionWithChapaV2(txRef);
  if (!isChapaV2PaymentPaid(chapaResult)) {
    throw new AppError(400, "Chapa transaction is not verified as successful", chapaResult);
  }

  if (!isChapaV2AmountMatch(chapaResult, Number(payment.amount))) {
    throw new AppError(400, "Chapa verified amount does not match expected payment amount", chapaResult);
  }

  await prisma.payments.update({
    where: { id: payment.id },
    data: {
      status: "paid",
      method: "chapa",
      reference: txRef,
    },
  });

  // Re-fetch so PostgreSQL trigger-set dates and generated certificate are returned
  const updatedPayment = await prisma.payments.findUnique({
    where: { id: payment.id },
    include: PAYMENT_INCLUDE,
  });

  res.status(200).json({ verified: true, payment: updatedPayment });
}

export async function handleChapaWebhook(req: Request, res: Response): Promise<void> {
  if (!verifyChapaWebhookSignature(req)) {
    throw new AppError(401, "Invalid Chapa webhook signature");
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const ref = extractWebhookReference(body);

  if (!ref) {
    throw new AppError(400, "Missing merchant_reference or tx_ref in webhook payload");
  }

  const payment = await prisma.payments.findFirst({
    where: { reference: ref },
    include: PAYMENT_INCLUDE,
  });

  if (!payment) {
    throw new AppError(404, "Matching payment record not found");
  }

  // Idempotent: if already paid, return immediately without calling Chapa again
  if (payment.status === "paid") {
    res.status(200).json({ received: true, verified: true, payment });
    return;
  }

  const chapaResult = await verifyTransactionWithChapaV2(ref);
  if (!isChapaV2PaymentPaid(chapaResult) || !isChapaV2AmountMatch(chapaResult, Number(payment.amount))) {
    res.status(200).json({ received: true, verified: false });
    return;
  }

  await prisma.payments.update({
    where: { id: payment.id },
    data: {
      status: "paid",
      method: "chapa",
      reference: ref,
    },
  });

  // Re-fetch so trigger-generated certificate and dates are included
  const updatedPayment = await prisma.payments.findUnique({
    where: { id: payment.id },
    include: PAYMENT_INCLUDE,
  });

  res.status(200).json({ received: true, verified: true, payment: updatedPayment });
}

export async function confirmManualPayment(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "payment id");
  const { method, reference } = confirmPaymentSchema.parse(req.body);

  const existing = await prisma.payments.findUnique({
    where: { id },
  });

  if (!existing) {
    throw new AppError(404, "Payment not found");
  }

  if (existing.status === "paid") {
    throw new AppError(409, "Payment is already confirmed as paid");
  }

  await prisma.payments.update({
    where: { id },
    data: {
      status: "paid",
      method,
      reference: reference !== undefined ? reference : existing.reference,
    },
  });

  // Re-fetch so PostgreSQL triggers (set_payment_dates + issue_certificate_on_payment) are reflected
  const updatedPayment = await prisma.payments.findUnique({
    where: { id },
    include: PAYMENT_INCLUDE,
  });

  res.status(200).json(updatedPayment);
}
