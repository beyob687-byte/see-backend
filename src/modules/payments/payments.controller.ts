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

const PAYMENT_INCLUDE = {
  applications: {
    include: {
      membership_types: true,
    },
  },
  certificates: true,
} as const;

interface ChapaInitResponse {
  status?: string;
  message?: unknown;
  data?: {
    checkout_url?: string;
  };
}

interface ChapaVerifyResponse {
  status?: string;
  message?: unknown;
  data?: {
    status?: string;
    tx_ref?: string;
    reference?: string;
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

async function verifyTransactionWithChapa(txRef: string): Promise<ChapaVerifyResponse> {
  const chapaSecret = getChapaSecretKey();
  const response = await fetch(
    `https://api.chapa.co/v1/transaction/verify/${encodeURIComponent(txRef)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${chapaSecret}`,
      },
    }
  );

  const data = (await response.json().catch(() => ({}))) as ChapaVerifyResponse;
  if (!response.ok) {
    throw new AppError(502, "Failed to verify transaction with Chapa", data);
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
  const tx_ref = `SEE-${payment.id.slice(0, 8)}-${Date.now()}`;

  const nameParts = payment.applications.full_name.trim().split(/\s+/);
  const first_name = nameParts[0] || "Member";
  const last_name = nameParts.slice(1).join(" ") || first_name;

  const appBaseUrl = (process.env.APP_BASE_URL || "http://localhost:5000").replace(/\/$/, "");
  const primaryOrigin = (process.env.CORS_ORIGIN || "http://localhost:3000")
    .split(",")[0]
    .trim()
    .replace(/\/$/, "");

  const callback_url = `${appBaseUrl}/api/payments/chapa/webhook`;
  const baseReturnUrl = customReturnUrl ?? `${primaryOrigin}/profile/payment-callback`;
  const returnUrlObj = new URL(baseReturnUrl);
  returnUrlObj.searchParams.set("tx_ref", tx_ref);
  const return_url = returnUrlObj.toString();

  const chapaRes = await fetch("https://api.chapa.co/v1/transaction/initialize", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${chapaSecret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: payment.amount.toString(),
      currency: payment.currency || "ETB",
      email: payment.applications.email,
      first_name,
      last_name,
      tx_ref,
      callback_url,
      return_url,
    }),
  });

  const chapaData = (await chapaRes.json().catch(() => ({}))) as ChapaInitResponse;
  if (!chapaRes.ok || chapaData.status !== "success" || !chapaData.data?.checkout_url) {
    throw new AppError(502, "Failed to initialize Chapa payment", chapaData);
  }

  await prisma.payments.update({
    where: { id: payment.id },
    data: {
      reference: tx_ref,
    },
  });

  res.status(200).json({
    checkout_url: chapaData.data.checkout_url,
    tx_ref,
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

  if (payment.status === "paid") {
    res.status(200).json({ verified: true, payment });
    return;
  }

  const chapaResult = await verifyTransactionWithChapa(txRef);
  const isSuccess =
    chapaResult.status === "success" && chapaResult.data?.status === "success";

  if (!isSuccess) {
    throw new AppError(400, "Chapa transaction is not verified as successful", chapaResult);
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
  const rawTxRef = body.tx_ref ?? body.trx_ref;
  const txRef = typeof rawTxRef === "string" ? rawTxRef.trim() : "";

  if (!txRef) {
    throw new AppError(400, "Missing tx_ref in webhook payload");
  }

  const payment = await prisma.payments.findFirst({
    where: { reference: txRef },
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

  const chapaResult = await verifyTransactionWithChapa(txRef);
  const isSuccess =
    chapaResult.status === "success" && chapaResult.data?.status === "success";

  if (!isSuccess) {
    res.status(200).json({ received: true, verified: false });
    return;
  }

  await prisma.payments.update({
    where: { id: payment.id },
    data: {
      status: "paid",
      method: "chapa",
      reference: txRef,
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
