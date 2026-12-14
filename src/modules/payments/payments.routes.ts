import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import {
  confirmManualPayment,
  handleChapaWebhook,
  initializeChapaPayment,
  listAllPayments,
  listMyPayments,
  verifyChapaPayment,
} from "./payments.controller.js";

const router = Router();

router.get("/me", authenticate, listMyPayments);
router.get("/", authenticate, authorize("admin", "finance"), listAllPayments);
router.post("/chapa/webhook", handleChapaWebhook);
router.get("/chapa/verify/:tx_ref", authenticate, verifyChapaPayment);
router.post("/:id/chapa/initialize", authenticate, initializeChapaPayment);
router.patch("/:id/confirm", authenticate, authorize("admin", "finance"), confirmManualPayment);

export default router;
