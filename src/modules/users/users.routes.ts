import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import { listUsers, updateUser } from "./users.controller.js";

const router = Router();

router.get("/", authenticate, authorize("admin"), listUsers);
router.patch("/:id", authenticate, authorize("admin"), updateUser);

export default router;
