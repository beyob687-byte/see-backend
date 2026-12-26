import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../config/prisma.js";
import {
  ALLOWED_DOC_TYPES,
  cleanupUploadedFiles,
  UPLOADS_ROOT,
} from "../../middlewares/upload.middleware.js";
import { notifyUser } from "../notifications/notifications.service.js";
import { AppError } from "../../utils/app-error.js";
import { parseUuidParam } from "../../utils/validators.js";
import {
  applyWithAccountSchema,
  createApplicationSchema,
  listApplicationsQuerySchema,
  reviewApplicationSchema,
  setApplicationFeeSchema,
} from "./applications.schema.js";

const AUTH_USER_SELECT = {
  id: true,
  email: true,
  full_name: true,
  role: true,
  is_active: true,
  created_at: true,
  updated_at: true,
} as const;

const SAFE_USER_SELECT = {
  id: true,
  email: true,
  full_name: true,
  role: true,
} as const;

const APPLICATION_INCLUDE = {
  membership_types: true,
  documents: true,
  payments: {
    include: {
      certificates: true,
    },
    orderBy: {
      created_at: "desc" as const,
    },
  },
} as const;

function collectDocEntries(
  uploadedFiles: Record<string, Express.Multer.File[]> | undefined
): Array<{
  doc_type: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
}> {
  const docEntries: Array<{
    doc_type: string;
    storage_path: string;
    file_name: string;
    mime_type: string;
    size_bytes: number;
  }> = [];

  if (!uploadedFiles) return docEntries;

  for (const docType of ALLOWED_DOC_TYPES) {
    const filesForType = uploadedFiles[docType];
    if (!filesForType) continue;
    for (const file of filesForType) {
      docEntries.push({
        doc_type: docType,
        storage_path: `/uploads/applications/${file.filename}`,
        file_name: file.originalname,
        mime_type: file.mimetype,
        size_bytes: file.size,
      });
    }
  }
  return docEntries;
}

export async function applyWithAccount(req: Request, res: Response): Promise<void> {
  const uploadedFiles = req.files as Record<string, Express.Multer.File[]> | undefined;

  try {
    const parsed = applyWithAccountSchema.parse(req.body);
    const normalizedEmail = parsed.email.toLowerCase();

    const existing = await prisma.users.findFirst({
      where: { email: { equals: normalizedEmail, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) {
      throw new AppError(409, "An account with this email already exists. Please log in first.");
    }

    const membershipType = await prisma.membership_types.findUnique({
      where: { id: parsed.membership_type_id },
    });
    if (!membershipType || !membershipType.is_active) {
      throw new AppError(404, "Selected membership type does not exist or is inactive");
    }

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      throw new AppError(500, "JWT_SECRET is not configured");
    }

    const passwordHash = await bcrypt.hash(parsed.password, 10);
    const docEntries = collectDocEntries(uploadedFiles);

    const { user, application } = await prisma.$transaction(async (tx) => {
      const createdUser = await tx.users.create({
        data: {
          email: normalizedEmail,
          password_hash: passwordHash,
          full_name: parsed.full_name,
          role: "member",
        },
        select: AUTH_USER_SELECT,
      });

      const createdApp = await tx.applications.create({
        data: {
          user_id: createdUser.id,
          membership_type_id: parsed.membership_type_id,
          status: "approved",
          full_name: parsed.full_name,
          email: normalizedEmail,
          phone: parsed.phone,
          national_id: parsed.national_id ?? null,
          referral_source: parsed.referral_source ?? null,
          membership_reasons: parsed.membership_reasons,
          details: parsed.details as Prisma.InputJsonValue,
        },
      });

      if (docEntries.length > 0) {
        await tx.documents.createMany({
          data: docEntries.map((doc) => ({
            application_id: createdApp.id,
            ...doc,
          })),
        });
      }

      if (membershipType.annual_fee !== null && Number(membershipType.annual_fee) > 0) {
        await tx.payments.create({
          data: {
            application_id: createdApp.id,
            amount: membershipType.annual_fee,
            currency: membershipType.currency,
            status: "pending",
          },
        });
      }

      const fullApp = await tx.applications.findUniqueOrThrow({
        where: { id: createdApp.id },
        include: APPLICATION_INCLUDE,
      });

      return { user: createdUser, application: fullApp };
    });

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      jwtSecret,
      { expiresIn: "7d" }
    );

    const pendingPayment = application.payments.find((p) => p.status === "pending");
    await notifyUser({
      userId: user.id,
      type: "application_submitted",
      title: "Membership Application Submitted",
      message: pendingPayment
        ? `Your account and ${application.membership_types.title} membership application have been submitted. Please complete your membership fee payment of ${pendingPayment.amount.toString()} ${pendingPayment.currency} to receive your membership certificate.`
        : `Your account and ${application.membership_types.title} membership application have been submitted successfully.`,
      link: "/profile",
      metadata: {
        applicationId: application.id,
        membershipTitle: application.membership_types.title,
        ...(pendingPayment
          ? {
              paymentId: pendingPayment.id,
              amount: pendingPayment.amount.toString(),
              currency: pendingPayment.currency,
            }
          : {}),
      },
      dedupeKey: `application_submitted:${application.id}`,
    });

    res.status(201).json({ token, user, application });
  } catch (err) {
    cleanupUploadedFiles(uploadedFiles);
    throw err;
  }
}

export async function createApplication(req: Request, res: Response): Promise<void> {
  const uploadedFiles = req.files as Record<string, Express.Multer.File[]> | undefined;

  try {
    const parsed = createApplicationSchema.parse(req.body);
    const userId = req.user!.id;

    const membershipType = await prisma.membership_types.findUnique({
      where: { id: parsed.membership_type_id },
    });

    if (!membershipType || !membershipType.is_active) {
      throw new AppError(404, "Selected membership type does not exist or is inactive");
    }

    const docEntries = collectDocEntries(uploadedFiles);

    const created = await prisma.$transaction(async (tx) => {
      const application = await tx.applications.create({
        data: {
          user_id: userId,
          membership_type_id: parsed.membership_type_id,
          status: "approved",
          full_name: parsed.full_name,
          email: parsed.email,
          phone: parsed.phone,
          national_id: parsed.national_id ?? null,
          referral_source: parsed.referral_source ?? null,
          membership_reasons: parsed.membership_reasons,
          details: parsed.details as Prisma.InputJsonValue,
        },
      });

      if (docEntries.length > 0) {
        await tx.documents.createMany({
          data: docEntries.map((doc) => ({
            application_id: application.id,
            ...doc,
          })),
        });
      }

      if (membershipType.annual_fee !== null && Number(membershipType.annual_fee) > 0) {
        await tx.payments.create({
          data: {
            application_id: application.id,
            amount: membershipType.annual_fee,
            currency: membershipType.currency,
            status: "pending",
          },
        });
      }

      return tx.applications.findUniqueOrThrow({
        where: { id: application.id },
        include: APPLICATION_INCLUDE,
      });
    });

    const pendingPayment = created.payments.find((p) => p.status === "pending");
    await notifyUser({
      userId: created.user_id,
      type: "application_submitted",
      title: "Membership Application Submitted",
      message: pendingPayment
        ? `Your ${created.membership_types.title} membership application has been submitted. Please complete your membership fee payment of ${pendingPayment.amount.toString()} ${pendingPayment.currency} to receive your membership certificate.`
        : `Your ${created.membership_types.title} membership application has been submitted successfully.`,
      link: "/profile",
      metadata: {
        applicationId: created.id,
        membershipTitle: created.membership_types.title,
        ...(pendingPayment
          ? {
              paymentId: pendingPayment.id,
              amount: pendingPayment.amount.toString(),
              currency: pendingPayment.currency,
            }
          : {}),
      },
      dedupeKey: `application_submitted:${created.id}`,
    });

    res.status(201).json(created);
  } catch (err) {
    cleanupUploadedFiles(uploadedFiles);
    throw err;
  }
}

export async function listMyApplications(req: Request, res: Response): Promise<void> {
  const userId = req.user!.id;

  const applications = await prisma.applications.findMany({
    where: { user_id: userId },
    include: APPLICATION_INCLUDE,
    orderBy: { created_at: "desc" },
  });

  res.status(200).json(applications);
}

export async function listAllApplications(req: Request, res: Response): Promise<void> {
  const { status, category, search } = listApplicationsQuerySchema.parse(req.query);

  const where: Prisma.applicationsWhereInput = {};

  if (status) {
    where.status = status;
  }

  if (category) {
    where.membership_types = {
      category: { equals: category, mode: "insensitive" },
    };
  }

  if (search) {
    where.OR = [
      { full_name: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
    ];
  }

  const applications = await prisma.applications.findMany({
    where,
    include: APPLICATION_INCLUDE,
    orderBy: { created_at: "desc" },
  });

  res.status(200).json(applications);
}

export async function getApplicationById(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "application id");

  const application = await prisma.applications.findUnique({
    where: { id },
    include: {
      ...APPLICATION_INCLUDE,
      users_applications_user_idTousers: { select: SAFE_USER_SELECT },
      users_applications_reviewed_byTousers: { select: SAFE_USER_SELECT },
    },
  });

  if (!application) {
    throw new AppError(404, "Application not found");
  }

  const isPrivileged = req.user!.role === "admin" || req.user!.role === "finance";
  if (!isPrivileged && application.user_id !== req.user!.id) {
    throw new AppError(403, "Forbidden: you do not have access to this application");
  }

  res.status(200).json(application);
}

export async function reviewApplication(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "application id");
  const { status, rejection_reason } = reviewApplicationSchema.parse(req.body);

  const existing = await prisma.applications.findUnique({
    where: { id },
    include: { membership_types: true },
  });

  if (!existing) {
    throw new AppError(404, "Application not found");
  }

  await prisma.applications.update({
    where: { id },
    data: {
      status,
      reviewed_by: req.user!.id,
      reviewed_at: new Date(),
      rejection_reason: status === "rejected" ? (rejection_reason ?? null) : null,
    },
  });

  // Auto-waive student volunteer track applications (converts trigger-created 800 ETB pending payment into paid waiver)
  const detailsObj =
    existing.details && typeof existing.details === "object" && !Array.isArray(existing.details)
      ? (existing.details as Record<string, unknown>)
      : {};

  if (
    status === "approved" &&
    existing.membership_types.subcategory === "student" &&
    detailsObj.volunteerTrack === true
  ) {
    const pendingPayment = await prisma.payments.findFirst({
      where: { application_id: id, status: "pending" },
      orderBy: { created_at: "desc" },
    });

    if (pendingPayment) {
      await prisma.payments.update({
        where: { id: pendingPayment.id },
        data: {
          amount: 0,
          status: "paid",
          method: "volunteer_waiver",
          reference: `VOLUNTEER-TRACK-${id.slice(0, 8)}`,
        },
      });
    }
  }

  // Re-fetch so PostgreSQL trigger-generated payments and certificates are included
  const updated = await prisma.applications.findUnique({
    where: { id },
    include: APPLICATION_INCLUDE,
  });

  if (updated && existing.status !== status) {
    if (status === "approved") {
      const pendingPayment = updated.payments.find((p) => p.status === "pending");
      const paidPayment = updated.payments.find((p) => p.status === "paid");

      await notifyUser({
        userId: existing.user_id,
        type: "application_approved",
        title: "Membership Application Approved",
        message: pendingPayment
          ? `Congratulations! Your ${existing.membership_types.title} application has been approved. Please complete your payment of ${pendingPayment.amount.toString()} ${pendingPayment.currency} to activate your membership.`
          : `Congratulations! Your ${existing.membership_types.title} application has been approved.`,
        link: "/profile",
        metadata: {
          applicationId: updated.id,
          membershipTitle: existing.membership_types.title,
          ...(pendingPayment
            ? {
                paymentId: pendingPayment.id,
                amount: pendingPayment.amount.toString(),
                currency: pendingPayment.currency,
              }
            : {}),
        },
        dedupeKey: `application_approved:${updated.id}`,
      });

      if (paidPayment?.certificates) {
        await notifyUser({
          userId: existing.user_id,
          type: "certificate_issued",
          title: "Membership Certificate Issued",
          message: `Your ${existing.membership_types.title} membership certificate (${paidPayment.certificates.certificate_number}) has been issued and is ready to view in your portal.`,
          link: "/profile",
          metadata: {
            applicationId: updated.id,
            paymentId: paidPayment.id,
            certificateId: paidPayment.certificates.id,
            certificateNumber: paidPayment.certificates.certificate_number,
            membershipTitle: existing.membership_types.title,
            ...(paidPayment.expires_at ? { expiresAt: paidPayment.expires_at.toISOString() } : {}),
          },
          dedupeKey: `certificate_issued:${paidPayment.certificates.id}`,
        });
      }
    } else if (status === "rejected") {
      await notifyUser({
        userId: existing.user_id,
        type: "application_rejected",
        title: "Membership Application Update",
        message: rejection_reason
          ? `Your ${existing.membership_types.title} membership application could not be approved at this time. Reason: ${rejection_reason}`
          : `Your ${existing.membership_types.title} membership application could not be approved at this time. Please check your portal for details.`,
        link: "/profile",
        metadata: {
          applicationId: updated.id,
          membershipTitle: existing.membership_types.title,
          ...(rejection_reason ? { rejectionReason: rejection_reason } : {}),
        },
        dedupeKey: `application_rejected:${updated.id}`,
      });
    }
  }

  res.status(200).json(updated);
}

export async function setApplicationFee(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "application id");
  const { amount, waive_immediately, note } = setApplicationFeeSchema.parse(req.body);

  const application = await prisma.applications.findUnique({
    where: { id },
    include: { membership_types: true },
  });

  if (!application) {
    throw new AppError(404, "Application not found");
  }

  if (application.status !== "approved") {
    throw new AppError(400, "Custom fee can only be set for an approved application");
  }

  const existingPending = await prisma.payments.findFirst({
    where: { application_id: id, status: "pending" },
    select: { id: true },
  });

  if (existingPending) {
    throw new AppError(409, "A pending payment already exists for this application");
  }

  const shouldWaive = amount === 0 || waive_immediately === true;
  const currency = application.membership_types.currency || "ETB";

  if (shouldWaive) {
    await prisma.payments.create({
      data: {
        application_id: id,
        amount,
        currency,
        status: "paid",
        method: "fee_waiver",
        reference: note || "BOARD-WAIVER",
      },
    });
  } else {
    await prisma.payments.create({
      data: {
        application_id: id,
        amount,
        currency,
        status: "pending",
        reference: note ?? null,
      },
    });
  }

  // Re-fetch so PostgreSQL triggers (set_payment_dates + issue_certificate_on_payment) are reflected
  const updated = await prisma.applications.findUnique({
    where: { id },
    include: APPLICATION_INCLUDE,
  });

  const latestPayment = updated?.payments[0];
  if (updated && latestPayment) {
    if (shouldWaive && latestPayment.status === "paid") {
      await notifyUser({
        userId: application.user_id,
        type: "payment_verified",
        title: "Membership Fee Waived & Confirmed",
        message: `Your ${application.membership_types.title} membership fee has been waived and confirmed.`,
        link: "/profile",
        metadata: {
          applicationId: application.id,
          paymentId: latestPayment.id,
          amount: latestPayment.amount.toString(),
          currency: latestPayment.currency,
          paymentMethod: latestPayment.method ?? "fee_waiver",
          reference: latestPayment.reference ?? undefined,
          membershipTitle: application.membership_types.title,
          ...(latestPayment.expires_at ? { expiresAt: latestPayment.expires_at.toISOString() } : {}),
        },
        dedupeKey: `payment_verified:${latestPayment.id}`,
      });

      if (latestPayment.certificates) {
        await notifyUser({
          userId: application.user_id,
          type: "certificate_issued",
          title: "Membership Certificate Issued",
          message: `Your ${application.membership_types.title} membership certificate (${latestPayment.certificates.certificate_number}) has been issued and is ready in your portal.`,
          link: "/profile",
          metadata: {
            applicationId: application.id,
            paymentId: latestPayment.id,
            certificateId: latestPayment.certificates.id,
            certificateNumber: latestPayment.certificates.certificate_number,
            membershipTitle: application.membership_types.title,
            ...(latestPayment.expires_at ? { expiresAt: latestPayment.expires_at.toISOString() } : {}),
          },
          dedupeKey: `certificate_issued:${latestPayment.certificates.id}`,
        });
      }
    } else if (latestPayment.status === "pending") {
      await notifyUser({
        userId: application.user_id,
        type: "payment_initiated",
        title: "Membership Fee Assigned",
        message: `A membership fee of ${latestPayment.amount.toString()} ${latestPayment.currency} has been assigned to your ${application.membership_types.title} application. Please complete your payment in the portal.`,
        link: "/profile",
        metadata: {
          applicationId: application.id,
          paymentId: latestPayment.id,
          amount: latestPayment.amount.toString(),
          currency: latestPayment.currency,
          reference: latestPayment.reference ?? undefined,
          membershipTitle: application.membership_types.title,
        },
        dedupeKey: `payment_fee_assigned:${latestPayment.id}`,
      });
    }
  }

  res.status(200).json(updated);
}

export async function renewApplication(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "application id");

  const application = await prisma.applications.findUnique({
    where: { id },
    include: { membership_types: true },
  });

  if (!application) {
    throw new AppError(404, "Application not found");
  }

  const isPrivileged = req.user!.role === "admin" || req.user!.role === "finance";
  if (!isPrivileged && application.user_id !== req.user!.id) {
    throw new AppError(403, "Forbidden: you do not have permission to renew this application");
  }

  if (application.status !== "approved") {
    throw new AppError(400, "Only approved applications can be renewed");
  }

  const existingPending = await prisma.payments.findFirst({
    where: { application_id: id, status: "pending" },
    select: { id: true },
  });

  if (existingPending) {
    throw new AppError(409, "A pending payment already exists for this application");
  }

  if (application.membership_types.annual_fee === null) {
    throw new AppError(
      400,
      "This membership type requires a custom fee. Please contact an administrator or finance officer to assign your renewal fee."
    );
  }

  const payment = await prisma.payments.create({
    data: {
      application_id: application.id,
      amount: application.membership_types.annual_fee,
      currency: application.membership_types.currency || "ETB",
      status: "pending",
    },
    include: {
      applications: {
        include: {
          membership_types: true,
        },
      },
      certificates: true,
    },
  });

  await notifyUser({
    userId: application.user_id,
    type: "membership_renewed",
    title: "Membership Renewal Initiated",
    message: `A renewal payment of ${payment.amount.toString()} ${payment.currency} has been created for your ${application.membership_types.title} membership. Please complete payment to extend your membership for another year.`,
    link: "/profile",
    metadata: {
      applicationId: application.id,
      paymentId: payment.id,
      amount: payment.amount.toString(),
      currency: payment.currency,
      membershipTitle: application.membership_types.title,
    },
    dedupeKey: `membership_renewed:${payment.id}`,
  });

  res.status(201).json(payment);
}

export async function deleteApplication(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "application id");

  const existing = await prisma.applications.findUnique({
    where: { id },
    include: { documents: true },
  });

  if (!existing) {
    throw new AppError(404, "Application not found");
  }

  const isAdmin = req.user!.role === "admin";
  const isOwner = existing.user_id === req.user!.id;

  if (!isAdmin && !isOwner) {
    throw new AppError(403, "Forbidden: you do not have permission to delete this application");
  }

  if (!isAdmin && existing.status !== "pending") {
    throw new AppError(403, "Only pending applications can be deleted by the applicant");
  }

  await prisma.applications.delete({
    where: { id },
  });

  // Best-effort cleanup of uploaded document files on disk
  for (const doc of existing.documents) {
    if (doc.storage_path.startsWith("/uploads/")) {
      const relative = doc.storage_path.slice("/uploads/".length);
      const filePath = path.join(UPLOADS_ROOT, relative);
      fs.unlink(filePath, () => {});
    }
  }

  res.status(200).json({ message: "Application deleted successfully" });
}
