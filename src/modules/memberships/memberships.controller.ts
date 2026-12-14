import type { Request, Response } from "express";
import { prisma } from "../../config/prisma.js";

export async function listMembershipTypes(_req: Request, res: Response): Promise<void> {
  const memberships = await prisma.membership_types.findMany({
    where: { is_active: true },
    orderBy: { id: "asc" },
  });

  res.status(200).json(memberships);
}
