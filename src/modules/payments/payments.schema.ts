import { z } from "zod";

export const listPaymentsQuerySchema = z.object({
  status: z.enum(["pending", "paid", "failed"]).optional(),
  method: z.string().trim().min(1).optional(),
});

export const initializeChapaSchema = z
  .object({
    return_url: z.string().url("return_url must be a valid URL").optional(),
  })
  .optional()
  .default({});

export const confirmPaymentSchema = z.object({
  method: z.string().trim().min(1, "Payment method is required").max(100),
  reference: z.string().trim().min(1).max(255).optional().nullable(),
});
