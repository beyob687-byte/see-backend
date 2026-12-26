import type { Request, Response } from "express";
import type { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import { parseUuidParam } from "../../utils/validators.js";
import {
  createAnnouncementSchema,
  listNotificationsQuerySchema,
} from "./notifications.schema.js";
import {
  ensureNotificationsTable,
  sendAdminAnnouncement,
} from "./notifications.service.js";

export async function listMyNotifications(req: Request, res: Response): Promise<void> {
  await ensureNotificationsTable();

  const userId = req.user!.id;
  const { unreadOnly, type, limit, offset } = listNotificationsQuerySchema.parse(req.query);

  const where: Prisma.notificationsWhereInput = { user_id: userId };
  if (unreadOnly) {
    where.is_read = false;
  }
  if (type) {
    where.type = type;
  }

  const [notifications, total, unreadCount] = await Promise.all([
    prisma.notifications.findMany({
      where,
      orderBy: { created_at: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.notifications.count({ where }),
    prisma.notifications.count({
      where: { user_id: userId, is_read: false },
    }),
  ]);

  res.status(200).json({
    notifications,
    unreadCount,
    total,
    limit,
    offset,
  });
}

export async function getUnreadNotificationCount(req: Request, res: Response): Promise<void> {
  await ensureNotificationsTable();

  const userId = req.user!.id;
  const unreadCount = await prisma.notifications.count({
    where: { user_id: userId, is_read: false },
  });

  res.status(200).json({ unreadCount });
}

export async function markNotificationRead(req: Request, res: Response): Promise<void> {
  await ensureNotificationsTable();

  const id = parseUuidParam(req.params.id, "notification id");
  const existing = await prisma.notifications.findUnique({ where: { id } });

  if (!existing) {
    throw new AppError(404, "Notification not found");
  }

  if (existing.user_id !== req.user!.id) {
    throw new AppError(403, "Forbidden: you can only update your own notifications");
  }

  if (existing.is_read) {
    res.status(200).json(existing);
    return;
  }

  const updated = await prisma.notifications.update({
    where: { id },
    data: {
      is_read: true,
      read_at: new Date(),
    },
  });

  res.status(200).json(updated);
}

export async function markNotificationUnread(req: Request, res: Response): Promise<void> {
  await ensureNotificationsTable();

  const id = parseUuidParam(req.params.id, "notification id");
  const existing = await prisma.notifications.findUnique({ where: { id } });

  if (!existing) {
    throw new AppError(404, "Notification not found");
  }

  if (existing.user_id !== req.user!.id) {
    throw new AppError(403, "Forbidden: you can only update your own notifications");
  }

  if (!existing.is_read) {
    res.status(200).json(existing);
    return;
  }

  const updated = await prisma.notifications.update({
    where: { id },
    data: {
      is_read: false,
      read_at: null,
    },
  });

  res.status(200).json(updated);
}

export async function markAllNotificationsRead(req: Request, res: Response): Promise<void> {
  await ensureNotificationsTable();

  const userId = req.user!.id;
  const result = await prisma.notifications.updateMany({
    where: {
      user_id: userId,
      is_read: false,
    },
    data: {
      is_read: true,
      read_at: new Date(),
    },
  });

  res.status(200).json({ updatedCount: result.count });
}

export async function createAnnouncement(req: Request, res: Response): Promise<void> {
  const parsed = createAnnouncementSchema.parse(req.body);
  const summary = await sendAdminAnnouncement(parsed);

  res.status(201).json(summary);
}
