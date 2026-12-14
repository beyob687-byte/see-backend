import type { Request, Response } from "express";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import { parseUuidParam } from "../../utils/validators.js";
import { revokeCertificateSchema } from "./certificates.schema.js";

interface VerifyCertificateRow {
  holder_name: string | null;
  cert_number: string;
  issued_on: Date;
  valid_until: Date | null;
  result: string;
}

export async function listMyCertificates(req: Request, res: Response): Promise<void> {
  const userId = req.user!.id;

  const certificates = await prisma.certificates.findMany({
    where: {
      payments: {
        applications: {
          user_id: userId,
        },
      },
    },
    include: {
      payments: {
        select: {
          id: true,
          amount: true,
          currency: true,
          status: true,
          method: true,
          reference: true,
          paid_at: true,
          expires_at: true,
          applications: {
            include: {
              membership_types: true,
            },
          },
        },
      },
    },
    orderBy: { issued_at: "desc" },
  });

  res.status(200).json(certificates);
}

export async function verifyCertificate(req: Request, res: Response): Promise<void> {
  const code = typeof req.params.code === "string" ? req.params.code.trim() : "";
  if (!code) {
    throw new AppError(400, "Verification code is required");
  }

  const rows = await prisma.$queryRaw<VerifyCertificateRow[]>`
    SELECT holder_name, cert_number, issued_on, valid_until, result
    FROM verify_certificate(${code})
  `;

  if (!rows || rows.length === 0) {
    res.status(404).json({ error: "Certificate not found" });
    return;
  }

  const row = rows[0];
  res.status(200).json({
    holder_name: row.holder_name,
    cert_number: row.cert_number,
    issued_on: row.issued_on,
    valid_until: row.valid_until,
    result: row.result,
  });
}

export async function revokeCertificate(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "certificate id");
  const { revoked_reason } = revokeCertificateSchema.parse(req.body);

  const existing = await prisma.certificates.findUnique({
    where: { id },
  });

  if (!existing) {
    throw new AppError(404, "Certificate not found");
  }

  const updated = await prisma.certificates.update({
    where: { id },
    data: {
      status: "revoked",
      revoked_at: new Date(),
      revoked_reason,
    },
  });

  res.status(200).json(updated);
}
