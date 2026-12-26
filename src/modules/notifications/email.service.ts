import type { EmailSendResult } from "./notifications.types.js";

const DEFAULT_RESEND_API_URL = "https://api.resend.com/emails";
const DEFAULT_EMAIL_FROM = "Social Enterprise Ethiopia <onboarding@resend.dev>";
const EMAIL_REQUEST_TIMEOUT_MS = 15_000;

export interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey?: string;
}

interface ResendApiResponse {
  id?: string;
  message?: string;
  name?: string;
}

function isEmailEnabled(): boolean {
  const raw = process.env.EMAIL_ENABLED;
  if (raw === undefined) return true;
  return raw.trim().toLowerCase() !== "false";
}

function sanitizeIdempotencyKey(key: string): string {
  return key
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, "_")
    .slice(0, 256);
}

/**
 * Sends a transactional email using Resend's REST API.
 * Never throws unhandled errors so email outages cannot fail business transactions.
 */
export async function sendEmailViaResend(params: SendEmailParams): Promise<EmailSendResult> {
  if (!isEmailEnabled()) {
    return { status: "skipped", error: "Email delivery disabled via EMAIL_ENABLED=false" };
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    console.warn(
      "[notifications] RESEND_API_KEY is not configured; skipping email delivery (in-app notification still saved)."
    );
    return { status: "skipped", error: "RESEND_API_KEY is not configured" };
  }

  const recipient = params.to.trim();
  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return { status: "skipped", error: "Recipient email address is invalid" };
  }

  const from = process.env.EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM;
  const replyTo = process.env.EMAIL_REPLY_TO?.trim();
  const apiUrl = process.env.RESEND_API_URL?.trim() || DEFAULT_RESEND_API_URL;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  if (params.idempotencyKey) {
    const sanitized = sanitizeIdempotencyKey(params.idempotencyKey);
    if (sanitized) {
      headers["Idempotency-Key"] = sanitized;
    }
  }

  const payload: Record<string, unknown> = {
    from,
    to: [recipient],
    subject: params.subject,
    html: params.html,
    text: params.text,
  };

  if (replyTo) {
    payload.reply_to = replyTo;
  }

  try {
    const response = await fetch(apiUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(EMAIL_REQUEST_TIMEOUT_MS),
    });

    const body = (await response.json().catch(() => ({}))) as ResendApiResponse;

    if (!response.ok) {
      const errorMessage = body.message || `Resend API responded with HTTP ${response.status}`;
      console.error("[notifications] Resend email delivery failed:", {
        status: response.status,
        error: errorMessage,
      });
      return { status: "failed", error: errorMessage.slice(0, 500) };
    }

    return {
      status: "sent",
      ...(body.id ? { providerMessageId: body.id } : {}),
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Unknown email delivery error";
    console.error("[notifications] Resend email request threw an error:", errorMessage);
    return { status: "failed", error: errorMessage.slice(0, 500) };
  }
}
