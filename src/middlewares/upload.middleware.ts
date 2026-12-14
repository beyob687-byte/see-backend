import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";

export const ALLOWED_DOC_TYPES = [
  "commercial_registration",
  "tin_document",
  "student_id_document",
  "enrollment_proof",
  "registration_document",
] as const;

export type AllowedDocType = (typeof ALLOWED_DOC_TYPES)[number];

export const UPLOADS_ROOT = path.resolve("uploads");
export const APPLICATION_UPLOADS_DIR = path.join(UPLOADS_ROOT, "applications");

fs.mkdirSync(APPLICATION_UPLOADS_DIR, { recursive: true });

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB (matches DB constraint size_bytes <= 5242880)

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(APPLICATION_UPLOADS_DIR, { recursive: true });
    cb(null, APPLICATION_UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ext.replace(/[^.a-z0-9]/g, "");
    cb(null, `${Date.now()}-${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
  },
});

export const applicationDocumentsUpload = upload.fields(
  ALLOWED_DOC_TYPES.map((name) => ({ name, maxCount: 5 }))
);

export function cleanupUploadedFiles(
  files: Express.Multer.File[] | Record<string, Express.Multer.File[]> | undefined
): void {
  if (!files) return;

  const list = Array.isArray(files) ? files : Object.values(files).flat();
  for (const file of list) {
    if (file.path) {
      fs.unlink(file.path, () => {});
    }
  }
}
