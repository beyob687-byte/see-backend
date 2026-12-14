import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import {
  createEvent,
  deleteEvent,
  getEventById,
  listEvents,
  updateEvent,
} from "./events.controller.js";

const router = Router();

router.get("/", listEvents);
router.get("/:id", getEventById);
router.post("/", authenticate, authorize("admin"), createEvent);
router.patch("/:id", authenticate, authorize("admin"), updateEvent);
router.delete("/:id", authenticate, authorize("admin"), deleteEvent);

export default router;
