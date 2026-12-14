import { z } from "zod";
import { AppError } from "./app-error.js";

export const uuidSchema = z.string().uuid("Invalid UUID format");

export function parseUuidParam(value: unknown, fieldName = "id"): string {
  const result = uuidSchema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, `Invalid ${fieldName}: must be a valid UUID`);
  }
  return result.data;
}
