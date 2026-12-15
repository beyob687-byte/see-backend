import type { Request, Response } from "express";
import { prisma } from "../../config/prisma.js";

interface CategoryCountRow {
  category: string;
  count: number;
}

interface MonthlyRevenueRow {
  month: string;
  amount: string | number;
  count: number;
}

export async function getAdminStats(_req: Request, res: Response): Promise<void> {
  const [
    totalUsers,
    activeUsers,
    appStatusGroups,
    categoryCounts,
    certStatusGroups,
    recentApplications,
  ] = await Promise.all([
    prisma.users.count(),
    prisma.users.count({ where: { is_active: true } }),
    prisma.applications.groupBy({
      by: ["status"],
      _count: { id: true },
    }),
    prisma.$queryRaw<CategoryCountRow[]>`
      SELECT mt.category, COUNT(a.id)::int AS count
      FROM membership_types mt
      LEFT JOIN applications a ON a.membership_type_id = mt.id
      GROUP BY mt.category
      ORDER BY mt.category ASC
    `,
    prisma.certificates.groupBy({
      by: ["status"],
      _count: { id: true },
    }),
    prisma.applications.findMany({
      take: 5,
      orderBy: { created_at: "desc" },
      include: {
        membership_types: true,
        payments: {
          include: { certificates: true },
          orderBy: { created_at: "desc" },
        },
      },
    }),
  ]);

  const appCounts: Record<string, number> = {
    pending: 0,
    approved: 0,
    rejected: 0,
  };
  let totalApplications = 0;
  for (const row of appStatusGroups) {
    appCounts[row.status] = row._count.id;
    totalApplications += row._count.id;
  }

  const certCounts: Record<string, number> = {
    valid: 0,
    revoked: 0,
  };
  let totalCertificates = 0;
  for (const row of certStatusGroups) {
    certCounts[row.status] = row._count.id;
    totalCertificates += row._count.id;
  }

  res.status(200).json({
    users: {
      total: totalUsers,
      active: activeUsers,
    },
    applications: {
      total: totalApplications,
      pending: appCounts.pending,
      approved: appCounts.approved,
      rejected: appCounts.rejected,
      byCategory: categoryCounts.map((row) => ({
        category: row.category,
        count: Number(row.count),
      })),
    },
    certificates: {
      total: totalCertificates,
      valid: certCounts.valid,
      revoked: certCounts.revoked,
    },
    recentApplications,
  });
}

export async function getFinanceSummary(_req: Request, res: Response): Promise<void> {
  const [
    paidAgg,
    pendingAgg,
    failedCount,
    methodGroups,
    monthlyRows,
    recentPayments,
  ] = await Promise.all([
    prisma.payments.aggregate({
      where: { status: "paid" },
      _sum: { amount: true },
      _count: { id: true },
    }),
    prisma.payments.aggregate({
      where: { status: "pending" },
      _sum: { amount: true },
      _count: { id: true },
    }),
    prisma.payments.count({
      where: { status: "failed" },
    }),
    prisma.payments.groupBy({
      by: ["method"],
      where: { status: "paid" },
      _sum: { amount: true },
      _count: { id: true },
    }),
    prisma.$queryRaw<MonthlyRevenueRow[]>`
      SELECT
        to_char(COALESCE(paid_at, created_at), 'YYYY-MM') AS month,
        COALESCE(SUM(amount), 0) AS amount,
        COUNT(id)::int AS count
      FROM payments
      WHERE status = 'paid'
      GROUP BY 1
      ORDER BY 1 ASC
    `,
    prisma.payments.findMany({
      take: 10,
      orderBy: { created_at: "desc" },
      include: {
        applications: {
          select: {
            id: true,
            full_name: true,
            email: true,
            membership_types: {
              select: {
                id: true,
                title: true,
                category: true,
                subcategory: true,
              },
            },
          },
        },
        certificates: true,
      },
    }),
  ]);

  const revenueByMethod = methodGroups.map((row) => ({
    method: row.method ?? "unknown",
    amount: Number(row._sum.amount ?? 0),
    count: row._count.id,
  }));

  const monthlyRevenue = monthlyRows.map((row) => ({
    month: row.month,
    amount: Number(row.amount ?? 0),
    count: Number(row.count),
  }));

  const recentTransactions = recentPayments.map((payment) => ({
    ...payment,
    applicant_name: payment.applications.full_name,
    applicant_email: payment.applications.email,
    membership_title: payment.applications.membership_types.title,
  }));

  res.status(200).json({
    totalRevenue: Number(paidAgg._sum.amount ?? 0),
    pendingAmount: Number(pendingAgg._sum.amount ?? 0),
    paidCount: paidAgg._count.id,
    pendingCount: pendingAgg._count.id,
    failedCount,
    revenueByMethod,
    monthlyRevenue,
    recentTransactions,
  });
}
