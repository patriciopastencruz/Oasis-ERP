import { NextRequest } from "next/server";
import QRCode from "qrcode";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getSessionContext } from "@/modules/platform/auth/application/session";
import { surveyBaseUrl } from "@/modules/lodging/application/survey-links";

const esc = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Hoja A4 con una etiqueta por módulo (QR + etapas) para imprimir, plastificar y pegar en la estructura.
export async function GET(req: NextRequest) {
  const ctx = await getSessionContext();
  if (!ctx) return Response.json({ error: "Sin sesión" }, { status: 401 });
  if (!["production.manage", "production.approve", "production.view"].some((p) => ctx.permissions.has(p)))
    return Response.json({ error: "Sin autorización" }, { status: 403 });
  const unit = ctx.units.find((u) => u.code === "OM");
  if (!unit) return Response.json({ error: "Sin unidad" }, { status: 403 });

  const project = req.nextUrl.searchParams.get("project") ?? "";
  const moduleId = req.nextUrl.searchParams.get("module") ?? "";
  if (!uuid.test(project) && !uuid.test(moduleId)) return Response.json({ error: "Falta el proyecto o el módulo" }, { status: 400 });

  const s = await createSupabaseServerClient();
  let query = s
    .from("om_production_modules")
    .select("id,code,label,project_number,project_name,route_name,has_bathroom,qr_token,om_production_stages(position,name)")
    .eq("business_unit_id", unit.id)
    .eq("status", "active")
    .order("module_number");
  query = uuid.test(moduleId) ? query.eq("id", moduleId) : query.eq("project_id", project);
  const { data: modules } = await query;
  const base = surveyBaseUrl(req.headers);

  const cards = await Promise.all(
    (modules ?? []).map(async (m) => {
      const svg = await QRCode.toString(`${base}/produccion/m/${m.qr_token}`, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      const stages = [...(m.om_production_stages ?? [])].sort((a, b) => a.position - b.position);
      return `<section class="card">
  <p class="brand">OASIS MODULARES · PRODUCCIÓN</p>
  <h2>${esc(m.code)}${m.label ? ` · ${esc(m.label)}` : ""}</h2>
  <p class="project">${esc(m.project_name)}</p>
  <p class="type">${esc(m.route_name)}${m.has_bathroom ? " · con baño" : ""}</p>
  <div class="qr">${svg}</div>
  <p class="cta">Escanea para iniciar o terminar tu etapa</p>
  <ol>${stages.map((st) => `<li>${esc(st.name)}</li>`).join("")}</ol>
</section>`;
    }),
  );

  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<title>Etiquetas QR de producción</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, sans-serif; color: #16202c; }
  .bar { padding: 12px 16px; background: #f1f5f9; display: flex; gap: 12px; align-items: center; }
  .bar button { background: #0b4f9c; color: #fff; border: 0; border-radius: 8px; padding: 8px 16px; font-weight: 600; cursor: pointer; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6mm; padding: 8mm; }
  .card { border: 1.5px solid #0b2f5f; border-radius: 5mm; padding: 5mm; text-align: center; break-inside: avoid; }
  .brand { margin: 0; font-size: 10px; letter-spacing: .16em; color: #0b4f9c; font-weight: 700; }
  h2 { margin: 3px 0 0; font-size: 22px; }
  .project { margin: 2px 0 0; font-size: 13px; font-weight: 600; }
  .type { margin: 2px 0 6px; font-size: 12px; color: #5c6f85; }
  .qr { width: 52mm; height: 52mm; margin: 0 auto; }
  .qr svg { width: 100%; height: 100%; }
  .cta { margin: 6px 0 4px; font-size: 13px; font-weight: 700; }
  ol { margin: 0; padding-left: 18px; text-align: left; font-size: 10px; color: #3d4d60; }
  @media print { .bar { display: none; } .grid { padding: 0; } }
</style></head><body>
<div class="bar"><button onclick="window.print()">Imprimir</button><span>${cards.length} etiqueta(s) · ${esc(base)}</span></div>
<div class="grid">${cards.join("\n") || "<p>No hay módulos activos.</p>"}</div>
</body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
