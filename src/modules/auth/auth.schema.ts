import { z } from "zod";

export const registerSchema = z.object({
  full_name: z.string().trim().min(2, "Full name must be at least 2 characters").max(200),
  email: z.string().trim().email("Invalid email address").max(255),
  password: z.string().min(6, "Password must be at least 6 characters").max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
});

export const updateProfileSchema = z
  .object({
    full_name: z.string().trim().min(2, "Full name must be at least 2 characters").max(200).optional(),
    currentPassword: z.string().min(1).optional(),
    newPassword: z.string().min(6, "New password must be at least 6 characters").max(128).optional(),
  })
  .refine((data) => data.full_name !== undefined || data.newPassword !== undefined, {
    message: "Provide at least full_name or password fields to update",
  })
  .refine((data) => !data.newPassword || Boolean(data.currentPassword), {
    message: "currentPassword is required when setting a newPassword",
    path: ["currentPassword"],
  });
