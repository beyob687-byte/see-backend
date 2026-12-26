import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import { applicationDocumentsUpload } from "../../middlewares/upload.middleware.js";
import {
  applyWithAccount,
  createApplication,
  deleteApplication,
  getApplicationById,
  listAllApplications,
  listMyApplications,
  renewApplication,
  reviewApplication,
  setApplicationFee,
} from "./applications.controller.js";

const router = Router();

router.post("/apply", applicationDocumentsUpload, applyWithAccount);
router.post("/", authenticate, applicationDocumentsUpload, createApplication);
router.get("/me", authenticate, listMyApplications);
router.get("/", authenticate, authorize("admin", "finance"), listAllApplications);
router.get("/:id", authenticate, getApplicationById);
router.patch("/:id/review", authenticate, authorize("admin"), reviewApplication);
router.patch("/:id/set-fee", authenticate, authorize("admin", "finance"), setApplicationFee);
router.post("/:id/renew", authenticate, renewApplication);
router.delete("/:id", authenticate, deleteApplication);

export default router;
