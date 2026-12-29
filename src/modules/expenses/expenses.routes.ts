import { Router } from "express";
import { authenticate, authorize } from "../../middlewares/auth.middleware.js";
import {
  createExpense,
  deleteExpense,
  listExpenses,
} from "./expenses.controller.js";

const router = Router();

router.get("/", authenticate, authorize("admin", "finance"), listExpenses);
router.post("/", authenticate, authorize("admin", "finance"), createExpense);
router.delete("/:id", authenticate, authorize("admin", "finance"), deleteExpense);

export default router;
