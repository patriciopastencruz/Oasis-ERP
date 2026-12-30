import { timingSafeEqual } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { alertIfDisconnected } from "@/modules/lucia/application/disconnect-alert";

function valid(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const value =
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(value),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Respaldo diario del aviso que pide el worker: si el propio worker está
// caído (por ejemplo, Render suspendido), nadie más avisaría.
export async function GET(request: Request) {
  if (!valid(request))
    return Response.json({ error: "No autorizado" }, { status: 401 });
  return Response.json({ ok: true, ...(await alertIfDisconnected(createSupabaseAdminClient())) });
}
