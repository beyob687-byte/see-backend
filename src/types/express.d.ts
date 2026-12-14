import "express";

export interface AuthUser {
  id: string;
  email: string;
  role: "member" | "admin" | "finance" | string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      rawBody?: Buffer;
    }
  }
}
