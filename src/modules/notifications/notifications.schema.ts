import { z } from "zod";
import { NOTIFICATION_TYPES } from "./notifications.types.js";

export const listNotificationsQuerySchema = z.object({
  unreadOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  type: z.enum(NOTIFICATION_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export const createAnnouncementSchema = z.object({
  title: z.string().trim().min(3, "Title must be at least 3 characters").max(200),
  message: z.string().trim().min(5, "Message must be at least 5 characters").max(5000),
  link: z
    .string()
    .trim()
    .max(500)
    .refine(
      (val) => val.startsWith("/") || val.startsWith("https://") || val.startsWith("http://"),
      { message: "link must be a relative path starting with / or an http(s) URL" }
    )
    .optional()
    .nullable(),
  targetRole: z.enum(["all", "member", "finance", "admin"]).optional().default("all"),
  userIds: z.array(z.string().uuid("Each userId must be a valid UUID")).max(500).optional(),
  sendEmail: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(3).max(120).optional(),
});
