import { z } from "zod";

function parseJsonArrayOrStringList(val: unknown): unknown {
  if (val === undefined || val === null || val === "") {
    return [];
  }
  if (Array.isArray(val)) {
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return val;
      }
    }
    return [trimmed];
  }
  return val;
}

function parseJsonObject(val: unknown): unknown {
  if (val === undefined || val === null || val === "") {
    return {};
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return {};
    try {
      return JSON.parse(trimmed);
    } catch {
      return "__INVALID_JSON__";
    }
  }
  return val;
}

function emptyToNull(val: unknown): unknown {
  if (typeof val === "string" && val.trim() === "") {
    return null;
  }
  return val;
}

export const createApplicationSchema = z.object({
  membership_type_id: z
    .union([z.string(), z.number(), z.bigint()])
    .transform((val) => String(val).trim())
    .refine((val) => /^\d+$/.test(val) && BigInt(val) > 0n, {
      message: "membership_type_id must be a positive integer",
    })
    .transform((val) => BigInt(val)),
  full_name: z.string().trim().min(2, "Full name is required").max(200),
  email: z.string().trim().email("Invalid email address").max(255),
  phone: z.string().trim().min(5, "Phone number is required").max(50),
  national_id: z.preprocess(emptyToNull, z.string().trim().max(100).nullable().optional()),
  referral_source: z.preprocess(emptyToNull, z.string().trim().max(200).nullable().optional()),
  membership_reasons: z.preprocess(
    parseJsonArrayOrStringList,
    z.array(z.string().trim().min(1)).default([])
  ),
  details: z.preprocess(
    parseJsonObject,
    z
      .record(z.string(), z.unknown())
      .refine((obj) => obj !== null && !Array.isArray(obj), {
        message: "details must be a valid JSON object",
      })
      .default({})
  ),
});

export const applyWithAccountSchema = createApplicationSchema.extend({
  password: z.string().min(6, "Password must be at least 6 characters").max(128),
});

export const listApplicationsQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  category: z.string().trim().min(1).optional(),
  search: z.string().trim().min(1).optional(),
});

export const reviewApplicationSchema = z.object({
  status: z.enum(["approved", "rejected"]),
  rejection_reason: z.string().trim().max(1000).optional().nullable(),
});

export const setApplicationFeeSchema = z.object({
  amount: z.coerce.number().min(0, "Amount must be greater than or equal to 0"),
  waive_immediately: z.boolean().optional().default(false),
  note: z.string().trim().max(255).optional().nullable(),
});
