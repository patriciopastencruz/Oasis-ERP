import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { alertIfDisconnected } from "@/modules/lucia/application/disconnect-alert";

export const runtime = "nodejs";

// Lo llama solo el worker de WhatsApp (Render) con LUCIA_WORKER_SECRET.
function authorized(request: Request) {
  const expected = process.env.LUCIA_WORKER_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!expected || expected.length < 32) return false;
  const given = Buffer.from(header.replace(/^Bearer\s+/i, ""));
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

const bodySchema = z.object({ disconnected_since: z.string().datetime() });

export async function POST(request: Request) {
  if (!authorized(request)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400 });
  return Response.json(await alertIfDisconnected(createSupabaseAdminClient(), parsed.data.disconnected_since));
}
