import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { prisma } from "../../config/prisma.js";
import { getJwtSecret } from "../../middlewares/auth.middleware.js";
import { notifyUser } from "../notifications/notifications.service.js";
import { AppError } from "../../utils/app-error.js";
import { loginSchema, registerSchema, updateProfileSchema } from "./auth.schema.js";

const SAFE_USER_SELECT = {
  id: true,
  email: true,
  full_name: true,
  role: true,
  is_active: true,
  created_at: true,
  updated_at: true,
} as const;

function signToken(user: { id: string; email: string; role: string }): string {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    getJwtSecret(),
    { expiresIn: "7d" }
  );
}

export async function register(req: Request, res: Response): Promise<void> {
  const { full_name, email, password } = registerSchema.parse(req.body);
  const normalizedEmail = email.toLowerCase();

  const existing = await prisma.users.findFirst({
    where: {
      email: { equals: normalizedEmail, mode: "insensitive" },
    },
    select: { id: true },
  });

  if (existing) {
    throw new AppError(409, "An account with this email already exists");
  }

  const password_hash = await bcrypt.hash(password, 10);

  const user = await prisma.users.create({
    data: {
      full_name,
      email: normalizedEmail,
      password_hash,
      role: "member",
    },
    select: SAFE_USER_SELECT,
  });

  const token = signToken(user);

  await notifyUser({
    userId: user.id,
    type: "registration_completed",
    title: "Welcome to Social Enterprise Ethiopia",
    message:
      "Your SEE Membership Portal account has been created successfully. You can now submit your membership application and manage your membership online.",
    link: "/profile",
    dedupeKey: `registration_completed:${user.id}`,
  });

  res.status(201).json({ token, user });
}

export async function login(req: Request, res: Response): Promise<void> {
  const { email, password } = loginSchema.parse(req.body);

  const userWithHash = await prisma.users.findFirst({
    where: {
      email: { equals: email.trim(), mode: "insensitive" },
    },
  });

  if (!userWithHash) {
    throw new AppError(401, "Invalid email or password");
  }

  if (!userWithHash.is_active) {
    throw new AppError(403, "This account has been deactivated");
  }

  const passwordValid = await bcrypt.compare(password, userWithHash.password_hash);
  if (!passwordValid) {
    throw new AppError(401, "Invalid email or password");
  }

  const { password_hash: _ignored, ...user } = userWithHash;
  const token = signToken(user);

  res.status(200).json({ token, user });
}

export async function getMe(req: Request, res: Response): Promise<void> {
  const userId = req.user!.id;

  const user = await prisma.users.findUnique({
    where: { id: userId },
    select: SAFE_USER_SELECT,
  });

  if (!user) {
    throw new AppError(404, "User not found");
  }

  res.status(200).json({ user });
}

export async function updateMe(req: Request, res: Response): Promise<void> {
  const userId = req.user!.id;
  const { full_name, currentPassword, newPassword } = updateProfileSchema.parse(req.body);

  const existing = await prisma.users.findUnique({
    where: { id: userId },
  });

  if (!existing) {
    throw new AppError(404, "User not found");
  }

  const data: { full_name?: string; password_hash?: string } = {};

  if (full_name !== undefined) {
    data.full_name = full_name;
  }

  if (newPassword !== undefined) {
    const valid = await bcrypt.compare(currentPassword!, existing.password_hash);
    if (!valid) {
      throw new AppError(400, "Current password is incorrect");
    }
    data.password_hash = await bcrypt.hash(newPassword, 10);
  }

  const user = await prisma.users.update({
    where: { id: userId },
    data,
    select: SAFE_USER_SELECT,
  });

  res.status(200).json({ user });
}
