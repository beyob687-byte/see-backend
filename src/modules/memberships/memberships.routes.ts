import { Router } from "express";
import { listMembershipTypes } from "./memberships.controller.js";

const router = Router();

router.get("/", listMembershipTypes);

export default router;
