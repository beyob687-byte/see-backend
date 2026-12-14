import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { AppError } from "../utils/app-error.js";

interface PrismaErrorLike {
  name?: string;
  code?: string;
  message?: string;
  meta?: Record<string, unknown>;
}

function extractPgTriggerMessage(message: string): string | null {
  const knownTriggers = [
    "A payment can only be created for an approved application",
    "A certificate can only be issued for a paid payment",
    "Unauthorized: You cannot change your own role.",
  ];

  for (const triggerMsg of knownTriggers) {
    if (message.includes(triggerMsg)) {
      return triggerMsg;
    }
  }

  const pgMatch = message.match(/Message:\s*`([^`]+)`/i);
  if (pgMatch?.[1]) {
    return pgMatch[1];
  }

  return null;
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: "Validation failed",
      details: err.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
    return;
  }

  if (err instanceof multer.MulterError) {
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? "File exceeds the 5MB maximum allowed size"
        : err.message;
    res.status(400).json({ error: message, code: err.code });
    return;
  }

  const prismaErr = err as PrismaErrorLike;
  if (prismaErr && typeof prismaErr === "object") {
    // Prisma known request errors
    if (prismaErr.code === "P2002") {
      const target = prismaErr.meta?.target;
      res.status(409).json({
        error: "A record with this unique value already exists",
        ...(target ? { details: target } : {}),
      });
      return;
    }

    if (prismaErr.code === "P2003") {
      res.status(400).json({
        error: "Referenced record does not exist",
        ...(prismaErr.meta ? { details: prismaErr.meta } : {}),
      });
      return;
    }

    if (prismaErr.code === "P2025") {
      res.status(404).json({
        error: "Record not found",
      });
      return;
    }

    if (prismaErr.code === "P2023" || prismaErr.code === "22P02") {
      res.status(400).json({
        error: "Invalid identifier or input format",
      });
      return;
    }

    if (prismaErr.code === "23505") {
      res.status(409).json({
        error: "Duplicate value violates a unique constraint",
      });
      return;
    }

    if (prismaErr.code === "23514") {
      res.status(400).json({
        error: "Input violates a database constraint",
      });
      return;
    }

    if (
      prismaErr.code === "P2004" ||
      prismaErr.code === "P2010" ||
      prismaErr.code === "P0001"
    ) {
      const triggerMsg =
        (typeof prismaErr.meta?.message === "string" && prismaErr.meta.message) ||
        (typeof prismaErr.message === "string" && extractPgTriggerMessage(prismaErr.message)) ||
        "Database rule or trigger rejected the operation";
      res.status(400).json({ error: triggerMsg });
      return;
    }

    if (prismaErr.name === "PrismaClientValidationError") {
      res.status(400).json({
        error: "Invalid database query parameters",
      });
      return;
    }

    // Check for raw PostgreSQL trigger exceptions bubbled through driver adapter
    if (typeof prismaErr.message === "string") {
      const triggerMsg = extractPgTriggerMessage(prismaErr.message);
      if (triggerMsg) {
        res.status(400).json({ error: triggerMsg });
        return;
      }
      if (prismaErr.message.includes("uq_users_email")) {
        res.status(409).json({ error: "An account with this email already exists" });
        return;
      }
      if (prismaErr.message.includes("uq_one_pending_payment")) {
        res.status(409).json({ error: "A pending payment already exists for this application" });
        return;
      }
    }
  }

  console.error("Unhandled error:", err);
  res.status(500).json({
    error: "Internal server error",
  });
}
