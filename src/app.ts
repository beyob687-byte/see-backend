import "./config/prisma.js";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import { errorHandler } from "./middlewares/error.middleware.js";
import { UPLOADS_ROOT } from "./middlewares/upload.middleware.js";
import analyticsRoutes from "./modules/analytics/analytics.routes.js";
import applicationsRoutes from "./modules/applications/applications.routes.js";
import authRoutes from "./modules/auth/auth.routes.js";
import certificatesRoutes from "./modules/certificates/certificates.routes.js";
import eventsRoutes from "./modules/events/events.routes.js";
import expensesRoutes from "./modules/expenses/expenses.routes.js";
import membershipsRoutes from "./modules/memberships/memberships.routes.js";
import notificationsRoutes from "./modules/notifications/notifications.routes.js";
import paymentsRoutes from "./modules/payments/payments.routes.js";
import usersRoutes from "./modules/users/users.routes.js";

const app = express();

const corsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(",").map((origin) => origin.trim()).filter(Boolean)
  : ["http://localhost:3000"];

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);
app.use(
  cors({
    origin: corsOrigins.length === 1 ? corsOrigins[0] : corsOrigins,
    credentials: true,
  })
);
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));

app.use(
  express.json({
    verify: (req, _res, buf) => {
      (req as express.Request).rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true }));

app.use("/uploads", express.static(UPLOADS_ROOT));

app.get("/api/health", (_req, res) => {
  res.status(200).json({ status: "ok" });
});

app.use("/api/auth", authRoutes);
app.use("/api/memberships", membershipsRoutes);
app.use("/api/applications", applicationsRoutes);
app.use("/api/payments", paymentsRoutes);
app.use("/api/notifications", notificationsRoutes);
app.use("/api/certificates", certificatesRoutes);
app.use("/api/events", eventsRoutes);
app.use("/api/expenses", expensesRoutes);
app.use("/api/users", usersRoutes);
app.use("/api", analyticsRoutes);

app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

app.use(errorHandler);

export default app;
