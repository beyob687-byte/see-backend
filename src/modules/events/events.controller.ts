import type { Request, Response } from "express";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import { parseUuidParam } from "../../utils/validators.js";
import { createEventSchema, updateEventSchema } from "./events.schema.js";

let eventsTableChecked = false;

async function ensureEventsTable(): Promise<void> {
  if (eventsTableChecked) return;

  const result = await prisma.$queryRaw<Array<{ reg: string | null }>>`
    SELECT to_regclass('public.events')::text AS reg
  `;

  if (!result[0]?.reg) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS public.events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_name text NOT NULL,
        description text,
        image_url text,
        registration_url text,
        organization_name text,
        event_date date,
        created_at timestamptz(6) NOT NULL DEFAULT now(),
        updated_at timestamptz(6) NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_events_event_date ON public.events (event_date);
    `);
  }

  eventsTableChecked = true;
}

export async function listEvents(_req: Request, res: Response): Promise<void> {
  await ensureEventsTable();

  const events = await prisma.events.findMany({
    orderBy: [{ event_date: "asc" }, { created_at: "desc" }],
  });

  res.status(200).json(events);
}

export async function getEventById(req: Request, res: Response): Promise<void> {
  await ensureEventsTable();
  const id = parseUuidParam(req.params.id, "event id");

  const event = await prisma.events.findUnique({
    where: { id },
  });

  if (!event) {
    throw new AppError(404, "Event not found");
  }

  res.status(200).json(event);
}

export async function createEvent(req: Request, res: Response): Promise<void> {
  await ensureEventsTable();
  const parsed = createEventSchema.parse(req.body);

  const event = await prisma.events.create({
    data: {
      event_name: parsed.event_name,
      description: parsed.description ?? null,
      image_url: parsed.image_url ?? null,
      registration_url: parsed.registration_url ?? null,
      organization_name: parsed.organization_name ?? null,
      event_date: parsed.event_date ?? null,
    },
  });

  res.status(201).json(event);
}

export async function updateEvent(req: Request, res: Response): Promise<void> {
  await ensureEventsTable();
  const id = parseUuidParam(req.params.id, "event id");
  const parsed = updateEventSchema.parse(req.body);

  const existing = await prisma.events.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!existing) {
    throw new AppError(404, "Event not found");
  }

  const event = await prisma.events.update({
    where: { id },
    data: parsed,
  });

  res.status(200).json(event);
}

export async function deleteEvent(req: Request, res: Response): Promise<void> {
  await ensureEventsTable();
  const id = parseUuidParam(req.params.id, "event id");

  const existing = await prisma.events.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!existing) {
    throw new AppError(404, "Event not found");
  }

  await prisma.events.delete({
    where: { id },
  });

  res.status(200).json({ message: "Event deleted successfully" });
}
