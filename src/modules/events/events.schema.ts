import { z } from "zod";

function emptyToNull(val: unknown): unknown {
  if (typeof val === "string" && val.trim() === "") {
    return null;
  }
  return val;
}

const optionalDateSchema = z.preprocess(
  emptyToNull,
  z
    .union([z.string(), z.date()])
    .transform((val, ctx) => {
      const date = val instanceof Date ? val : new Date(val);
      if (Number.isNaN(date.getTime())) {
        ctx.addIssue({
          code: "custom",
          message: "event_date must be a valid date",
        });
        return z.NEVER;
      }
      return date;
    })
    .nullable()
    .optional()
);

const optionalUrlSchema = z.preprocess(
  emptyToNull,
  z.string().trim().url("Must be a valid URL").max(2000).nullable().optional()
);

export const createEventSchema = z.object({
  event_name: z.string().trim().min(1, "event_name is required").max(300),
  description: z.preprocess(emptyToNull, z.string().trim().max(5000).nullable().optional()),
  image_url: optionalUrlSchema,
  registration_url: optionalUrlSchema,
  organization_name: z.preprocess(emptyToNull, z.string().trim().max(300).nullable().optional()),
  event_date: optionalDateSchema,
});

export const updateEventSchema = createEventSchema
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update",
  });
