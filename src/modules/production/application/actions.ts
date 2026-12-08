"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { productionErrorMessage } from "../domain/production";
import { PRODUCTION_APPROVE, PRODUCTION_MANAGE, PRODUCTION_WORK, productionContext } from "./queries";

const uuid = z.string().uuid();
const token = z.string().regex(/^[a-f0-9]{32}$/);

function go(path: string, key: "success" | "error", message: string): never {
  const [base, hash] = path.split("#");
  const separator = base.includes("?") ? "&" : "?";
  redirect(`${base}${separator}${key}=${encodeURIComponent(message)}${hash ? `#${hash}` : ""}`);
}

function fail(path: string, error: { message: string }): never {
  console.error("[production]", error.message);
  go(path, "error", productionErrorMessage(error.message));
}

const ACTION_DONE: Record<string, string> = {
  start: "Etapa iniciada. Cuando termines, vuelve a escanear y marca «Terminar».",
  join: "Quedaste registrado en esta etapa.",
  stop: "Etapa detenida. Se avisó al encargado de obra.",
  resume: "Etapa reanudada.",
  finish: "Etapa terminada. Se avisó al encargado de obra para el V°B°.",
  approve: "V°B° registrado. La siguiente etapa quedó habilitada.",
  observe: "Etapa observada. El operador debe corregir y volver a terminarla.",
};

/** Marca desde el QR: iniciar, unirse, detener, reanudar, terminar, aprobar u observar. */
export async function productionActAction(form: FormData) {
  await productionContext(PRODUCTION_WORK, PRODUCTION_APPROVE);
  const parsed = z
    .object({
      token,
      stage_id: uuid,
      action: z.enum(["start", "join", "stop", "resume", "finish", "approve", "observe"]),
      reason: z.string().trim().max(20).default(""),
      comment: z.string().trim().max(500).default(""),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) go("/produccion", "error", "No se pudo leer la marca. Vuelve a escanear el QR.");
  const back = `/produccion/m/${parsed.data.token}`;
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("om_production_act", {
    p_token: parsed.data.token,
    p_stage: parsed.data.stage_id,
    p_action: parsed.data.action,
    p_payload: { reason: parsed.data.reason, comment: parsed.data.comment },
  });
  if (error) fail(back, error);
  revalidatePath("/produccion", "layout");
  go(back, "success", ACTION_DONE[parsed.data.action]);
}

export async function createModulesAction(form: FormData) {
  await productionContext(PRODUCTION_MANAGE);
  const projectId = uuid.safeParse(form.get("project_id"));
  if (!projectId.success) go("/sales/projects", "error", "Proyecto inválido.");
  const back = `/sales/projects/${projectId.data}?tab=produccion`;
  const parsed = z
    .object({
      route_code: z.string().trim().min(1).max(12),
      quantity: z.coerce.number().int().min(1).max(20),
      label: z.string().trim().max(80).default(""),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) go(back, "error", "Elige el tipo de módulo y una cantidad entre 1 y 20.");
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("om_production_create_modules", {
    p_project: projectId.data,
    p_payload: {
      ...parsed.data,
      has_bathroom: form.get("has_bathroom") === "on",
      quotation_line_id: uuid.safeParse(form.get("quotation_line_id")).success ? String(form.get("quotation_line_id")) : null,
    },
  });
  if (error) fail(back, error);
  revalidatePath(`/sales/projects/${projectId.data}`);
  revalidatePath("/produccion", "layout");
  const n = Number(data);
  go(back, "success", n === 1 ? "Módulo creado. Imprime su etiqueta QR." : `${n} módulos creados. Imprime sus etiquetas QR.`);
}

export async function addExtraStageAction(form: FormData) {
  await productionContext(PRODUCTION_MANAGE, PRODUCTION_APPROVE);
  const moduleId = uuid.safeParse(form.get("module_id"));
  if (!moduleId.success) go("/produccion", "error", "Módulo inválido.");
  const back = `/produccion/modulos/${moduleId.data}`;
  const days = Number(String(form.get("days") ?? "").replace(",", "."));
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("om_production_add_extra_stage", {
    p_module: moduleId.data,
    p_name: String(form.get("name") ?? ""),
    p_days: Number.isFinite(days) ? days : null,
  });
  if (error) fail(back, error);
  revalidatePath("/produccion", "layout");
  go(back, "success", "Trabajo adicional agregado al final del módulo.");
}

export async function cancelModuleAction(form: FormData) {
  await productionContext(PRODUCTION_MANAGE);
  const moduleId = uuid.safeParse(form.get("module_id"));
  if (!moduleId.success) go("/produccion", "error", "Módulo inválido.");
  const back = `/produccion/modulos/${moduleId.data}`;
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("om_production_cancel_module", {
    p_module: moduleId.data,
    p_reason: String(form.get("reason") ?? ""),
  });
  if (error) fail(back, error);
  revalidatePath("/produccion", "layout");
  go(back, "success", "Módulo anulado.");
}

/** Corrige la hora de una marca. La hora llega como hora local de Santiago (AAAA-MM-DDTHH:mm). */
export async function correctEventAction(form: FormData) {
  await productionContext(PRODUCTION_APPROVE, PRODUCTION_MANAGE);
  const moduleId = uuid.safeParse(form.get("module_id"));
  const eventId = uuid.safeParse(form.get("event_id"));
  if (!moduleId.success || !eventId.success) go("/produccion", "error", "Marca inválida.");
  const back = `/produccion/modulos/${moduleId.data}`;
  const local = String(form.get("new_at") ?? "");
  const newAt = santiagoLocalToIso(local);
  if (!newAt) go(back, "error", "Indica la fecha y hora corregidas.");
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("om_production_correct_event", {
    p_event: eventId.data,
    p_new_at: newAt,
    p_reason: String(form.get("reason") ?? ""),
  });
  if (error) fail(back, error);
  revalidatePath("/produccion", "layout");
  go(back, "success", "Hora corregida. La marca original quedó registrada como anulada.");
}

/** Asigna o quita un operador de un módulo. Vuelve a la pantalla desde donde se hizo. */
export async function assignOperatorAction(form: FormData) {
  await productionContext(PRODUCTION_MANAGE, PRODUCTION_APPROVE);
  const moduleId = uuid.safeParse(form.get("module_id"));
  const profileId = uuid.safeParse(form.get("profile_id"));
  const rawBack = String(form.get("back") ?? "");
  const back = /^\/(produccion|sales\/projects)\/[\w\-/?=&]*$/.test(rawBack) ? rawBack : "/produccion";
  if (!moduleId.success || !profileId.success) go(back, "error", "Elige el operador.");
  const remove = form.get("remove") === "1";
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("om_production_assign", { p_module: moduleId.data, p_profile: profileId.data, p_remove: remove });
  if (error) fail(back, error);
  revalidatePath("/produccion", "layout");
  revalidatePath("/sales/projects", "layout");
  go(back, "success", remove ? "Operador quitado del módulo." : "Operador asignado. Ya ve el módulo en su teléfono.");
}

export async function setHolidayAction(form: FormData) {
  await productionContext(PRODUCTION_MANAGE);
  const back = "/produccion/configuracion";
  const day = String(form.get("holiday") ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) go(back, "error", "Indica la fecha del feriado.");
  const remove = form.get("remove") === "1";
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("om_production_set_holiday", {
    p_day: day,
    p_name: String(form.get("name") ?? ""),
    p_remove: remove,
  });
  if (error) fail(back, error);
  revalidatePath("/produccion", "layout");
  go(back, "success", remove ? "Feriado quitado." : "Feriado guardado.");
}

/** Convierte "AAAA-MM-DDTHH:mm" en hora de Santiago a ISO UTC, respetando el horario de verano. */
function santiagoLocalToIso(local: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Diferencia entre UTC y Santiago en ese instante (−3 o −4 h).
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const asLocal = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  return new Date(guess + (guess - asLocal)).toISOString();
}
