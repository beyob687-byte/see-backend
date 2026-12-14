import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import type { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../config/prisma.js";
import {
  ALLOWED_DOC_TYPES,
  cleanupUploadedFiles,
  UPLOADS_ROOT,
} from "../../middlewares/upload.middleware.js";
import { AppError } from "../../utils/app-error.js";
import { parseUuidParam } from "../../utils/validators.js";
import {
  createApplicationSchema,
  listApplicationsQuerySchema,
  reviewApplicationSchema,
} from "./applications.schema.js";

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
  },
} as const;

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

    const docEntries: Array<{
      doc_type: string;
      storage_path: string;
      file_name: string;
      mime_type: string;
      size_bytes: number;
    }> = [];

    if (uploadedFiles) {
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
    }

    const created = await prisma.$transaction(async (tx) => {
      const application = await tx.applications.create({
        data: {
          user_id: userId,
          membership_type_id: parsed.membership_type_id,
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

      return tx.applications.findUniqueOrThrow({
        where: { id: application.id },
        include: APPLICATION_INCLUDE,
      });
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
    select: { id: true },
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

  // Re-fetch so PostgreSQL trigger-generated pending payment (create_payment_on_approval) is included
  const updated = await prisma.applications.findUnique({
    where: { id },
    include: APPLICATION_INCLUDE,
  });

  res.status(200).json(updated);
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
