import type { Request, Response } from "express";
import type { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import { parseUuidParam } from "../../utils/validators.js";
import {
  createExpenseSchema,
  listExpensesQuerySchema,
} from "./expenses.schema.js";

let expensesTableChecked = false;

async function ensureExpensesTable(): Promise<void> {
  if (expensesTableChecked) return;

  const result = await prisma.$queryRaw<Array<{ reg: string | null }>>`
    SELECT to_regclass('public.expenses')::text AS reg
  `;

  if (!result[0]?.reg) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.expenses (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        description text NOT NULL,
        category text NOT NULL,
        amount numeric(12, 2) NOT NULL,
        currency text NOT NULL DEFAULT 'ETB',
        expense_date date NOT NULL,
        recorded_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
        created_at timestamptz(6) NOT NULL DEFAULT now(),
        updated_at timestamptz(6) NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_expenses_expense_date ON public.expenses (expense_date);
    `);
  }

  expensesTableChecked = true;
}

export async function listExpenses(req: Request, res: Response): Promise<void> {
  await ensureExpensesTable();
  const { startDate, endDate, category } = listExpensesQuerySchema.parse(req.query);

  const where: Prisma.expensesWhereInput = {};
  if (category) {
    where.category = { equals: category, mode: "insensitive" };
  }
  if (startDate || endDate) {
    where.expense_date = {};
    if (startDate) where.expense_date.gte = new Date(startDate);
    if (endDate) where.expense_date.lte = new Date(endDate);
  }

  const rows = await prisma.expenses.findMany({
    where,
    orderBy: [{ expense_date: "desc" }, { created_at: "desc" }],
  });

  res.status(200).json(
    rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
    }))
  );
}

export async function createExpense(req: Request, res: Response): Promise<void> {
  await ensureExpensesTable();
  const parsed = createExpenseSchema.parse(req.body);

  const created = await prisma.expenses.create({
    data: {
      description: parsed.description,
      category: parsed.category,
      amount: parsed.amount,
      currency: parsed.currency || "ETB",
      expense_date: parsed.expense_date,
      recorded_by: req.user?.id ?? null,
    },
  });

  res.status(201).json({
    ...created,
    amount: Number(created.amount),
  });
}

export async function deleteExpense(req: Request, res: Response): Promise<void> {
  await ensureExpensesTable();
  const id = parseUuidParam(req.params.id, "expense id");

  const existing = await prisma.expenses.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!existing) {
    throw new AppError(404, "Expense not found");
  }

  await prisma.expenses.delete({ where: { id } });
  res.status(200).json({ message: "Expense deleted successfully" });
}
