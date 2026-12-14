import { z } from "zod";

export const revokeCertificateSchema = z.object({
  revoked_reason: z.string().trim().min(1, "revoked_reason is required").max(1000),
});
