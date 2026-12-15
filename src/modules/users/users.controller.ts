import type { Request, Response } from "express";
import type { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import { parseUuidParam } from "../../utils/validators.js";
import { listUsersQuerySchema, updateUserSchema } from "./users.schema.js";

const ADMIN_USER_SELECT = {
  id: true,
  email: true,
  full_name: true,
  role: true,
  is_active: true,
  created_at: true,
  updated_at: true,
  _count: {
    select: {
      applications_applications_user_idTousers: true,
    },
  },
} as const;

function formatAdminUser(user: {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  _count: { applications_applications_user_idTousers: number };
}) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    role: user.role,
    is_active: user.is_active,
    created_at: user.created_at,
    updated_at: user.updated_at,
    _count: {
      applications: user._count.applications_applications_user_idTousers,
    },
  };
}

export async function listUsers(req: Request, res: Response): Promise<void> {
  const { role, search } = listUsersQuerySchema.parse(req.query);

  const where: Prisma.usersWhereInput = {};
  if (role) {
    where.role = role;
  }
  if (search) {
    where.OR = [
      { full_name: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
    ];
  }

  const users = await prisma.users.findMany({
    where,
    select: ADMIN_USER_SELECT,
    orderBy: { created_at: "desc" },
  });

  res.status(200).json(users.map(formatAdminUser));
}

export async function updateUser(req: Request, res: Response): Promise<void> {
  const id = parseUuidParam(req.params.id, "user id");
  const { role, is_active } = updateUserSchema.parse(req.body);

  if (req.user!.id === id) {
    if (is_active === false) {
      throw new AppError(400, "You cannot deactivate your own account");
    }
    if (role !== undefined && role !== "admin") {
      throw new AppError(400, "You cannot demote your own account");
    }
  }

  const existing = await prisma.users.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!existing) {
    throw new AppError(404, "User not found");
  }

  const data: Prisma.usersUpdateInput = {};
  if (role !== undefined) {
    data.role = role;
  }
  if (is_active !== undefined) {
    data.is_active = is_active;
  }

  const updated = await prisma.users.update({
    where: { id },
    data,
    select: ADMIN_USER_SELECT,
  });

  res.status(200).json(formatAdminUser(updated));
}
