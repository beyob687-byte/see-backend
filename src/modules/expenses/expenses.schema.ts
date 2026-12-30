import { z } from "zod";

export const createExpenseSchema = z.object({
  description: z.string().trim().min(1, "description is required").max(500),
  category: z.string().trim().min(1, "category is required").max(150),
  amount: z.coerce.number().positive("amount must be greater than 0"),
  currency: z.string().trim().min(1).max(10).default("ETB").optional(),
  expense_date: z
    .union([z.string(), z.date()])
    .transform((val, ctx) => {
      const date = val instanceof Date ? val : new Date(val);
      if (Number.isNaN(date.getTime())) {
        ctx.addIssue({
          code: "custom",
          message: "expense_date must be a valid date",
        });
        return z.NEVER;
      }
      return date;
    }),
});

export const listExpensesQuerySchema = z.object({
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional(),
  category: z.string().trim().optional(),
});
