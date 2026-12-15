import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import { getAdminStats, getFinanceSummary } from "./analytics.controller.js";

const router = Router();

router.get("/admin/stats", authenticate, authorize("admin", "finance"), getAdminStats);
router.get("/finance/summary", authenticate, authorize("admin", "finance"), getFinanceSummary);

export default router;
