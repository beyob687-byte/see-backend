export const NOTIFICATION_TYPES = [
  "registration_completed",
  "application_submitted",
  "application_approved",
  "application_rejected",
  "payment_initiated",
  "payment_verified",
  "payment_failed",
  "membership_renewed",
  "certificate_issued",
  "certificate_revoked",
  "admin_announcement",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export type EmailDeliveryStatus = "pending" | "sent" | "failed" | "skipped";

export interface NotificationMetadata {
  applicationId?: string;
  paymentId?: string;
  certificateId?: string;
  certificateNumber?: string;
  verificationCode?: string;
  reference?: string;
  amount?: string | number;
  currency?: string;
  paymentMethod?: string;
  membershipTitle?: string;
  expiresAt?: string;
  rejectionReason?: string;
  revokedReason?: string;
  announcementId?: string;
  [key: string]: string | number | boolean | null | undefined;
}

export interface CreateNotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  link?: string | null;
  metadata?: NotificationMetadata;
  dedupeKey?: string | null;
  sendEmail?: boolean;
}

export interface EmailSendResult {
  status: Exclude<EmailDeliveryStatus, "pending">;
  providerMessageId?: string;
  error?: string;
}
