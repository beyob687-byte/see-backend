import { z } from "zod";

export const listUsersQuerySchema = z.object({
  role: z.enum(["member", "admin", "finance"]).optional(),
  search: z.string().trim().min(1).optional(),
});

export const updateUserSchema = z
  .object({
    role: z.enum(["member", "admin", "finance"]).optional(),
    is_active: z.boolean().optional(),
  })
  .refine((data) => data.role !== undefined || data.is_active !== undefined, {
    message: "Provide at least role or is_active to update",
  });
