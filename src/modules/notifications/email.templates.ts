import type { NotificationMetadata, NotificationType } from "./notifications.types.js";

export interface RenderedNotificationEmail {
  subject: string;
  html: string;
  text: string;
}

export interface NotificationEmailTemplateInput {
  recipientName: string;
  type: NotificationType;
  title: string;
  message: string;
  link?: string | null;
  metadata?: NotificationMetadata | null;
  createdAt: Date;
}

interface TypePresentation {
  subjectPrefix: string;
  badgeLabel: string;
  badgeBg: string;
  badgeColor: string;
  accentColor: string;
  ctaLabel: string;
  defaultPath: string;
}

const APP_NAME = "Social Enterprise Ethiopia";
const APP_SHORT_NAME = "SEE Membership Portal";

const TYPE_PRESENTATION: Record<NotificationType, TypePresentation> = {
  registration_completed: {
    subjectPrefix: "Welcome",
    badgeLabel: "Account Created",
    badgeBg: "#ecfdf5",
    badgeColor: "#065f46",
    accentColor: "#047857",
    ctaLabel: "Go to Your Account",
    defaultPath: "/profile",
  },
  application_submitted: {
    subjectPrefix: "Application Received",
    badgeLabel: "Application Submitted",
    badgeBg: "#eff6ff",
    badgeColor: "#1e40af",
    accentColor: "#1d4ed8",
    ctaLabel: "View Your Application",
    defaultPath: "/profile",
  },
  application_approved: {
    subjectPrefix: "Application Approved",
    badgeLabel: "Approved",
    badgeBg: "#ecfdf5",
    badgeColor: "#065f46",
    accentColor: "#047857",
    ctaLabel: "Continue to Payment",
    defaultPath: "/profile",
  },
  application_rejected: {
    subjectPrefix: "Application Update",
    badgeLabel: "Application Reviewed",
    badgeBg: "#fef2f2",
    badgeColor: "#991b1b",
    accentColor: "#b91c1c",
    ctaLabel: "Review Application Details",
    defaultPath: "/profile",
  },
  payment_initiated: {
    subjectPrefix: "Payment Initiated",
    badgeLabel: "Action Required",
    badgeBg: "#fffbeb",
    badgeColor: "#92400e",
    accentColor: "#b45309",
    ctaLabel: "View Payment Status",
    defaultPath: "/profile",
  },
  payment_verified: {
    subjectPrefix: "Payment Confirmed",
    badgeLabel: "Payment Verified",
    badgeBg: "#ecfdf5",
    badgeColor: "#065f46",
    accentColor: "#047857",
    ctaLabel: "View Payment Receipt",
    defaultPath: "/profile",
  },
  payment_failed: {
    subjectPrefix: "Payment Unsuccessful",
    badgeLabel: "Payment Failed",
    badgeBg: "#fef2f2",
    badgeColor: "#991b1b",
    accentColor: "#b91c1c",
    ctaLabel: "Retry Payment",
    defaultPath: "/profile",
  },
  membership_renewed: {
    subjectPrefix: "Membership Renewal",
    badgeLabel: "Renewal Pending",
    badgeBg: "#fffbeb",
    badgeColor: "#92400e",
    accentColor: "#b45309",
    ctaLabel: "Complete Renewal Payment",
    defaultPath: "/profile",
  },
  certificate_issued: {
    subjectPrefix: "Certificate Issued",
    badgeLabel: "Certificate Ready",
    badgeBg: "#ecfdf5",
    badgeColor: "#065f46",
    accentColor: "#047857",
    ctaLabel: "View Membership Certificate",
    defaultPath: "/profile",
  },
  certificate_revoked: {
    subjectPrefix: "Certificate Notice",
    badgeLabel: "Certificate Revoked",
    badgeBg: "#fef2f2",
    badgeColor: "#991b1b",
    accentColor: "#b91c1c",
    ctaLabel: "View Membership Status",
    defaultPath: "/profile",
  },
  admin_announcement: {
    subjectPrefix: "Announcement",
    badgeLabel: "Official Announcement",
    badgeBg: "#f5f3ff",
    badgeColor: "#5b21b6",
    accentColor: "#6d28d9",
    ctaLabel: "Open SEE Portal",
    defaultPath: "/profile",
  },
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getPrimaryFrontendOrigin(): string {
  const configured =
    process.env.FRONTEND_URL || process.env.CORS_ORIGIN || "http://localhost:3000";
  return configured.split(",")[0].trim().replace(/\/$/, "");
}

export function resolveActionUrl(link?: string | null, fallbackPath?: string): string | null {
  const target = (link && link.trim()) || (fallbackPath && fallbackPath.trim()) || "";
  if (!target) return null;

  if (target.startsWith("/")) {
    return `${getPrimaryFrontendOrigin()}${target}`;
  }

  try {
    const parsed = new URL(target);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }

  return null;
}

function formatDateTime(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(date);
}

function formatAmount(amount: string | number, currency?: string): string {
  const num = Number(amount);
  const curr = (currency || "ETB").toUpperCase();
  if (!Number.isFinite(num)) {
    return `${String(amount)} ${curr}`;
  }
  return `${num.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${curr}`;
}

interface DetailRow {
  label: string;
  value: string;
}

function buildDetailRows(
  metadata: NotificationMetadata | null | undefined,
  createdAt: Date
): DetailRow[] {
  const rows: DetailRow[] = [];

  if (metadata) {
    if (metadata.membershipTitle) {
      rows.push({ label: "Membership Tier", value: String(metadata.membershipTitle) });
    }
    if (metadata.amount !== undefined && metadata.amount !== null && metadata.amount !== "") {
      rows.push({
        label: "Amount",
        value: formatAmount(metadata.amount, metadata.currency ? String(metadata.currency) : "ETB"),
      });
    }
    if (metadata.paymentMethod) {
      rows.push({ label: "Payment Method", value: String(metadata.paymentMethod) });
    }
    if (metadata.reference) {
      rows.push({ label: "Reference Number", value: String(metadata.reference) });
    }
    if (metadata.certificateNumber) {
      rows.push({ label: "Certificate Number", value: String(metadata.certificateNumber) });
    }
    if (metadata.expiresAt) {
      const expDate = new Date(String(metadata.expiresAt));
      rows.push({
        label: "Valid Until",
        value: Number.isNaN(expDate.getTime())
          ? String(metadata.expiresAt)
          : formatDateTime(expDate),
      });
    }
    if (metadata.rejectionReason) {
      rows.push({ label: "Review Note", value: String(metadata.rejectionReason) });
    }
    if (metadata.revokedReason) {
      rows.push({ label: "Revocation Reason", value: String(metadata.revokedReason) });
    }
  }

  rows.push({ label: "Date & Time", value: formatDateTime(createdAt) });
  return rows;
}

export function renderNotificationEmail(
  input: NotificationEmailTemplateInput
): RenderedNotificationEmail {
  const presentation = TYPE_PRESENTATION[input.type] ?? TYPE_PRESENTATION.admin_announcement;
  const recipientName = input.recipientName.trim() || "Member";
  const actionUrl = resolveActionUrl(input.link, presentation.defaultPath);
  const details = buildDetailRows(input.metadata, input.createdAt);

  const subject = `${presentation.subjectPrefix}: ${input.title} — ${APP_NAME}`;

  const detailsHtml = details
    .map(
      (row) => `
      <tr>
        <td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;color:#6b7280;font-size:13px;font-weight:600;width:38%;vertical-align:top;">
          ${escapeHtml(row.label)}
        </td>
        <td style="padding:10px 14px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:13px;font-weight:500;vertical-align:top;">
          ${escapeHtml(row.value)}
        </td>
      </tr>`
    )
    .join("");

  const ctaHtml = actionUrl
    ? `
      <div style="margin:28px 0 8px 0;text-align:left;">
        <a href="${escapeHtml(actionUrl)}"
           style="display:inline-block;background-color:${presentation.accentColor};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:8px;">
          ${escapeHtml(presentation.ctaLabel)}
        </a>
      </div>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f3f4f6;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
          <!-- Brand Header -->
          <tr>
            <td style="background-color:#064e3b;padding:24px 32px;">
              <div style="font-size:18px;font-weight:700;color:#ffffff;letter-spacing:0.2px;">
                ${APP_NAME}
              </div>
              <div style="font-size:12px;color:#a7f3d0;margin-top:4px;">
                ${APP_SHORT_NAME}
              </div>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding:32px;">
              <div style="margin-bottom:16px;">
                <span style="display:inline-block;background-color:${presentation.badgeBg};color:${presentation.badgeColor};font-size:12px;font-weight:600;padding:4px 12px;border-radius:9999px;">
                  ${escapeHtml(presentation.badgeLabel)}
                </span>
              </div>

              <h1 style="margin:0 0 12px 0;font-size:20px;line-height:1.35;color:#111827;font-weight:700;">
                ${escapeHtml(input.title)}
              </h1>

              <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#374151;">
                Hello ${escapeHtml(recipientName)},
              </p>

              <p style="margin:0 0 24px 0;font-size:15px;line-height:1.65;color:#1f2937;white-space:pre-line;">
                ${escapeHtml(input.message)}
              </p>

              <!-- Summary Details Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
                ${detailsHtml}
              </table>

              ${ctaHtml}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color:#f9fafb;padding:20px 32px;border-top:1px solid #e5e7eb;">
              <p style="margin:0 0 6px 0;font-size:12px;color:#6b7280;line-height:1.5;">
                You received this email because of activity on your ${APP_NAME} account.
              </p>
              <p style="margin:0;font-size:12px;color:#9ca3af;">
                &copy; ${new Date().getUTCFullYear()} ${APP_NAME}. All rights reserved.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const detailsText = details.map((row) => `- ${row.label}: ${row.value}`).join("\n");
  const text = [
    `${APP_NAME} — ${APP_SHORT_NAME}`,
    "",
    input.title,
    "",
    `Hello ${recipientName},`,
    "",
    input.message,
    "",
    "Details:",
    detailsText,
    ...(actionUrl ? ["", `${presentation.ctaLabel}: ${actionUrl}`] : []),
    "",
    `This is an automated notification from ${APP_NAME}.`,
  ].join("\n");

  return { subject, html, text };
}
