import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import { applicationDocumentsUpload } from "../../middlewares/upload.middleware.js";
import {
  createApplication,
  deleteApplication,
  getApplicationById,
  listAllApplications,
  listMyApplications,
  reviewApplication,
} from "./applications.controller.js";

const router = Router();

router.post("/", authenticate, applicationDocumentsUpload, createApplication);
router.get("/me", authenticate, listMyApplications);
router.get("/", authenticate, authorize("admin", "finance"), listAllApplications);
router.get("/:id", authenticate, getApplicationById);
router.patch("/:id/review", authenticate, authorize("admin"), reviewApplication);
router.delete("/:id", authenticate, deleteApplication);

export default router;
