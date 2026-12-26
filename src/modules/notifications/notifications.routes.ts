import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import {
  createAnnouncement,
  getUnreadNotificationCount,
  listMyNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  markNotificationUnread,
} from "./notifications.controller.js";

const router = Router();

router.get("/", authenticate, listMyNotifications);
router.get("/unread-count", authenticate, getUnreadNotificationCount);
router.patch("/read-all", authenticate, markAllNotificationsRead);
router.post("/announcements", authenticate, authorize("admin"), createAnnouncement);
router.patch("/:id/read", authenticate, markNotificationRead);
router.patch("/:id/unread", authenticate, markNotificationUnread);

export default router;
