import type { Request, Response } from "express";
import { prisma } from "../../config/prisma.js";
import { notifyUser } from "../notifications/notifications.service.js";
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

const CERTIFICATE_INCLUDE = {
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
} as const;

function pickNonEmptyString(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return null;
}

function getPrimaryFrontendOrigin(): string {
  return (process.env.CORS_ORIGIN || "http://localhost:3000")
    .split(",")[0]
    .trim()
    .replace(/\/$/, "");
}

function enrichCertificate<
  T extends {
    status: string;
    certificate_number: string;
    verification_code: string;
    issued_at: Date;
    payments: {
      expires_at: Date | null;
      applications: {
        full_name: string;
        details: unknown;
        membership_types: {
          title: string;
          category: string;
        };
      };
    };
  },
>(cert: T) {
  const application = cert.payments.applications;
  const details =
    application.details &&
    typeof application.details === "object" &&
    !Array.isArray(application.details)
      ? (application.details as Record<string, unknown>)
      : {};

  const holder_name =
    pickNonEmptyString(details.companyName) ||
    pickNonEmptyString(details.institutionName) ||
    pickNonEmptyString(details.organizationName) ||
    pickNonEmptyString(details.nomineeName) ||
    application.full_name;

  const expires_at = cert.payments.expires_at;
  let computed_status: "valid" | "expired" | "revoked" = "valid";
  if (cert.status === "revoked") {
    computed_status = "revoked";
  } else if (expires_at && expires_at.getTime() < Date.now()) {
    computed_status = "expired";
  }

  return {
    ...cert,
    holder_name,
    membership_title: application.membership_types.title,
    membership_category: application.membership_types.category,
    certificate_number: cert.certificate_number,
    issued_at: cert.issued_at,
    expires_at,
    verification_code: cert.verification_code,
    verification_url: `${getPrimaryFrontendOrigin()}/?verify=${cert.verification_code}`,
    computed_status,
  };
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
    include: CERTIFICATE_INCLUDE,
    orderBy: { issued_at: "desc" },
  });

  res.status(200).json(certificates.map(enrichCertificate));
}

export async function getCertificateById(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "certificate id");

  const certificate = await prisma.certificates.findUnique({
    where: { id },
    include: CERTIFICATE_INCLUDE,
  });

  if (!certificate) {
    throw new AppError(404, "Certificate not found");
  }

  const isPrivileged = req.user!.role === "admin" || req.user!.role === "finance";
  if (!isPrivileged && certificate.payments.applications.user_id !== req.user!.id) {
    throw new AppError(403, "Forbidden: you do not have access to this certificate");
  }

  res.status(200).json(enrichCertificate(certificate));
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
    include: {
      payments: {
        select: {
          id: true,
          application_id: true,
          applications: {
            select: {
              user_id: true,
              membership_types: {
                select: { title: true },
              },
            },
          },
        },
      },
    },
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

  if (existing.status !== "revoked") {
    await notifyUser({
      userId: existing.payments.applications.user_id,
      type: "certificate_revoked",
      title: "Membership Certificate Revoked",
      message: `Your ${existing.payments.applications.membership_types.title} membership certificate (${updated.certificate_number}) has been revoked. Reason: ${revoked_reason}`,
      link: "/profile",
      metadata: {
        applicationId: existing.payments.application_id,
        paymentId: existing.payments.id,
        certificateId: updated.id,
        certificateNumber: updated.certificate_number,
        membershipTitle: existing.payments.applications.membership_types.title,
        revokedReason: revoked_reason,
      },
      dedupeKey: `certificate_revoked:${updated.id}`,
    });
  }

  res.status(200).json(updated);
}
