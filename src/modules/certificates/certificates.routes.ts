import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import {
  listMyCertificates,
  revokeCertificate,
  verifyCertificate,
} from "./certificates.controller.js";

const router = Router();

router.get("/me", authenticate, listMyCertificates);
router.get("/verify/:code", verifyCertificate);
router.patch("/:id/revoke", authenticate, authorize("admin"), revokeCertificate);

export default router;
