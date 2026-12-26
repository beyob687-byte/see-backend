import crypto from "node:crypto";
import type { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../config/prisma.js";
import { sendEmailViaResend } from "./email.service.js";
import { renderNotificationEmail } from "./email.templates.js";
import type {
  CreateNotificationInput,
  EmailDeliveryStatus,
  NotificationMetadata,
  NotificationType,
} from "./notifications.types.js";

let notificationsTableChecked = false;

export async function ensureNotificationsTable(): Promise<void> {
  if (notificationsTableChecked) return;

  const result = await prisma.$queryRaw<Array<{ reg: string | null }>>`
    SELECT to_regclass('public.notifications')::text AS reg
  `;

  if (!result[0]?.reg) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE ON UPDATE NO ACTION,
        type text NOT NULL,
        title text NOT NULL,
        message text NOT NULL,
        link text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        dedupe_key text UNIQUE,
        is_read boolean NOT NULL DEFAULT false,
        read_at timestamptz(6),
        email_status text NOT NULL DEFAULT 'skipped'
          CHECK (email_status IN ('pending', 'sent', 'failed', 'skipped')),
        email_sent_at timestamptz(6),
        email_error text,
        created_at timestamptz(6) NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_user_created
        ON public.notifications (user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_read
        ON public.notifications (user_id, is_read);
    `);
  }

  notificationsTableChecked = true;
}

export function resetNotificationsTableCheckForTests(): void {
  notificationsTableChecked = false;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string };
  return (
    e.code === "P2002" ||
    e.code === "23505" ||
    (typeof e.message === "string" && e.message.includes("dedupe_key"))
  );
}

export interface NotifyUserResult {
  created: boolean;
  notificationId: string;
  emailStatus: EmailDeliveryStatus;
}

/**
 * Unified notification entry point:
 * 1. Creates the persistent in-app notification (with atomic dedupe_key protection).
 * 2. Sends the matching branded email to the recipient's registered user email via Resend.
 * 3. Never throws unhandled errors so notification/email failures never break business operations.
 */
export async function notifyUser(input: CreateNotificationInput): Promise<NotifyUserResult | null> {
  try {
    await ensureNotificationsTable();

    const dedupeKey = input.dedupeKey?.trim() || null;
    const shouldSendEmail = input.sendEmail !== false;
    const metadataObj: NotificationMetadata = input.metadata ?? {};

    let notification: {
      id: string;
      user_id: string;
      type: string;
      title: string;
      message: string;
      link: string | null;
      metadata: Prisma.JsonValue;
      email_status: string;
      created_at: Date;
    };

    try {
      notification = await prisma.notifications.create({
        data: {
          user_id: input.userId,
          type: input.type,
          title: input.title,
          message: input.message,
          link: input.link ?? null,
          metadata: metadataObj as Prisma.InputJsonValue,
          dedupe_key: dedupeKey,
          email_status: shouldSendEmail ? "pending" : "skipped",
        },
      });
    } catch (err) {
      if (dedupeKey && isUniqueConstraintError(err)) {
        const existing = await prisma.notifications.findUnique({
          where: { dedupe_key: dedupeKey },
          select: { id: true, email_status: true },
        });
        if (existing) {
          return {
            created: false,
            notificationId: existing.id,
            emailStatus: existing.email_status as EmailDeliveryStatus,
          };
        }
      }
      throw err;
    }

    if (!shouldSendEmail) {
      return {
        created: true,
        notificationId: notification.id,
        emailStatus: "skipped",
      };
    }

    const recipient = await prisma.users.findUnique({
      where: { id: input.userId },
      select: {
        id: true,
        email: true,
        full_name: true,
        is_active: true,
      },
    });

    if (!recipient || !recipient.is_active || !recipient.email) {
      const reason = !recipient
        ? "Recipient user record not found"
        : !recipient.is_active
          ? "Recipient account is inactive"
          : "Recipient has no email address";

      await prisma.notifications
        .update({
          where: { id: notification.id },
          data: { email_status: "skipped", email_error: reason },
        })
        .catch(() => {});

      return {
        created: true,
        notificationId: notification.id,
        emailStatus: "skipped",
      };
    }

    const rendered = renderNotificationEmail({
      recipientName: recipient.full_name,
      type: notification.type as NotificationType,
      title: notification.title,
      message: notification.message,
      link: notification.link,
      metadata: metadataObj,
      createdAt: notification.created_at,
    });

    const emailResult = await sendEmailViaResend({
      to: recipient.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey: dedupeKey || notification.id,
    });

    await prisma.notifications
      .update({
        where: { id: notification.id },
        data: {
          email_status: emailResult.status,
          email_sent_at: emailResult.status === "sent" ? new Date() : null,
          email_error: emailResult.error ?? null,
        },
      })
      .catch((updateErr) => {
        console.error(
          "[notifications] Failed to persist email delivery status:",
          updateErr instanceof Error ? updateErr.message : String(updateErr)
        );
      });

    return {
      created: true,
      notificationId: notification.id,
      emailStatus: emailResult.status,
    };
  } catch (err) {
    console.error(
      "[notifications] Failed to create/deliver notification:",
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}

export interface SendAnnouncementInput {
  title: string;
  message: string;
  link?: string | null;
  targetRole?: "all" | "member" | "finance" | "admin";
  userIds?: string[];
  sendEmail?: boolean;
  idempotencyKey?: string;
}

export interface SendAnnouncementSummary {
  announcementId: string;
  totalRecipients: number;
  notificationsCreated: number;
  duplicatesSkipped: number;
  emailsSent: number;
  emailsFailed: number;
  emailsSkipped: number;
}

export async function sendAdminAnnouncement(
  input: SendAnnouncementInput
): Promise<SendAnnouncementSummary> {
  await ensureNotificationsTable();

  const announcementId = input.idempotencyKey?.trim() || crypto.randomUUID();
  const where: Prisma.usersWhereInput = { is_active: true };

  if (input.userIds && input.userIds.length > 0) {
    where.id = { in: input.userIds };
  } else if (input.targetRole && input.targetRole !== "all") {
    where.role = input.targetRole;
  }

  const recipients = await prisma.users.findMany({
    where,
    select: { id: true },
  });

  const summary: SendAnnouncementSummary = {
    announcementId,
    totalRecipients: recipients.length,
    notificationsCreated: 0,
    duplicatesSkipped: 0,
    emailsSent: 0,
    emailsFailed: 0,
    emailsSkipped: 0,
  };

  const BATCH_SIZE = 5;
  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const batch = recipients.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map((recipient) =>
        notifyUser({
          userId: recipient.id,
          type: "admin_announcement",
          title: input.title,
          message: input.message,
          link: input.link ?? "/profile",
          metadata: { announcementId },
          dedupeKey: `admin_announcement:${announcementId}:${recipient.id}`,
          sendEmail: input.sendEmail ?? true,
        })
      )
    );

    for (const result of results) {
      if (!result) continue;
      if (!result.created) {
        summary.duplicatesSkipped += 1;
        continue;
      }
      summary.notificationsCreated += 1;
      if (result.emailStatus === "sent") summary.emailsSent += 1;
      else if (result.emailStatus === "failed") summary.emailsFailed += 1;
      else summary.emailsSkipped += 1;
    }
  }

  return summary;
}
