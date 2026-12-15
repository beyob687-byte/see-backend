import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import {
  getCertificateById,
  listMyCertificates,
  revokeCertificate,
  verifyCertificate,
} from "./certificates.controller.js";

const router = Router();

router.get("/me", authenticate, listMyCertificates);
router.get("/verify/:code", verifyCertificate);
router.get("/:id", authenticate, getCertificateById);
router.patch("/:id/revoke", authenticate, authorize("admin"), revokeCertificate);

export default router;
