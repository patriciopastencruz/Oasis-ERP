import "server-only";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requireSession } from "@/modules/platform/auth/application/session";
import {
  summarizeModule,
  summarizeStages,
  type ProductionEvent,
  type StageInput,
  type StageSummary,
} from "../domain/production";

export const PRODUCTION_VIEW = "production.view";
export const PRODUCTION_WORK = "production.work";
export const PRODUCTION_APPROVE = "production.approve";
export const PRODUCTION_MANAGE = "production.manage";
const ALL = [PRODUCTION_VIEW, PRODUCTION_WORK, PRODUCTION_APPROVE, PRODUCTION_MANAGE];

/** Sesión de Oasis Modulares con al menos uno de los permisos pedidos (por defecto, cualquiera de producción). */
export async function productionContext(...anyOf: string[]) {
  const ctx = await requireSession();
  const needed = anyOf.length ? anyOf : ALL;
  if (!needed.some((p) => ctx.permissions.has(p))) redirect("/no-access");
  const unit = ctx.units.find((u) => u.code === "OM");
  if (!unit) redirect("/no-access");
  return {
    ctx,
    unit,
    supabase: await createSupabaseServerClient(),
    canView: ctx.permissions.has(PRODUCTION_VIEW),
    canWork: ctx.permissions.has(PRODUCTION_WORK),
    canApprove: ctx.permissions.has(PRODUCTION_APPROVE),
    canManage: ctx.permissions.has(PRODUCTION_MANAGE),
  };
}

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export type ProductionModule = {
  id: string;
  project_id: string;
  project_number: string | null;
  project_name: string;
  module_number: number;
  code: string;
  label: string | null;
  route_name: string;
  has_bathroom: boolean;
  qr_token: string;
  status: "active" | "cancelled";
  cancel_reason: string | null;
  created_at: string;
};

export type Route = { id: string; code: string; name: string; kind: "module" | "addon"; allows_bathroom: boolean; stages: Array<{ position: number; name: string; standard_days: number }> };

const MODULE_SELECT =
  "id,project_id,project_number,project_name,module_number,code,label,route_name,has_bathroom,qr_token,status,cancel_reason,created_at";
const EVENT_SELECT = "id,seq,stage_id,kind,occurred_at,actor_id,actor_name,reason,comment,voided_at,module_id";

export async function loadHolidays(supabase: Supabase, unitId: string) {
  const { data } = await supabase
    .from("om_production_holidays")
    .select("holiday,name")
    .eq("business_unit_id", unitId)
    .order("holiday");
  return (data ?? []) as Array<{ holiday: string; name: string }>;
}

export async function loadRoutes(supabase: Supabase, unitId: string): Promise<Route[]> {
  const { data } = await supabase
    .from("om_production_routes")
    .select("id,code,name,kind,allows_bathroom,sort_order,om_production_route_stages(position,name,standard_days)")
    .eq("business_unit_id", unitId)
    .eq("active", true)
    .order("sort_order");
  return (data ?? []).map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    kind: r.kind,
    allows_bathroom: r.allows_bathroom,
    stages: [...(r.om_production_route_stages ?? [])]
      .map((s) => ({ position: s.position, name: s.name, standard_days: Number(s.standard_days) }))
      .sort((a, b) => a.position - b.position),
  }));
}

export type Assignment = { id: string; module_id: string; profile_id: string; operator_name: string | null; assigned_at: string };

export type ModuleWithSummary = ProductionModule & {
  assignments: Assignment[];
  stages: StageSummary[];
  summary: ReturnType<typeof summarizeModule>;
};

/** Carga módulos con sus etapas y marcas y calcula horas efectivas (nada de esto se guarda). */
async function withSummaries(supabase: Supabase, modules: ProductionModule[], unitId: string, now = new Date()): Promise<ModuleWithSummary[]> {
  if (!modules.length) return [];
  const ids = modules.map((m) => m.id);
  const [{ data: stages }, { data: events }, holidayRows, { data: assignments }] = await Promise.all([
    supabase.from("om_production_stages").select("id,module_id,position,name,standard_days,source").in("module_id", ids).order("position"),
    supabase.from("om_production_events").select(EVENT_SELECT).in("module_id", ids).order("occurred_at").order("seq"),
    loadHolidays(supabase, unitId),
    supabase
      .from("om_production_assignments")
      .select("id,module_id,profile_id,operator_name,assigned_at")
      .in("module_id", ids)
      .is("removed_at", null)
      .order("assigned_at"),
  ]);
  const holidays = new Set(holidayRows.map((h) => h.holiday));
  return modules.map((m) => {
    const own: StageInput[] = (stages ?? [])
      .filter((s) => s.module_id === m.id)
      .map((s) => ({ id: s.id, position: s.position, name: s.name, standard_days: Number(s.standard_days), source: s.source }));
    const ev = (events ?? []).filter((e) => e.module_id === m.id) as unknown as ProductionEvent[];
    const summaries = summarizeStages(own, ev, holidays, now);
    const assigned = ((assignments ?? []) as Assignment[]).filter((a) => a.module_id === m.id);
    return { ...m, assignments: assigned, stages: summaries, summary: summarizeModule(summaries, m.status === "cancelled", holidays, now) };
  });
}

export async function loadModuleByToken(supabase: Supabase, unitId: string, token: string) {
  if (!/^[a-f0-9]{32}$/.test(token)) return null;
  const { data } = await supabase.from("om_production_modules").select(MODULE_SELECT).eq("qr_token", token).eq("business_unit_id", unitId).maybeSingle();
  if (!data) return null;
  return (await withSummaries(supabase, [data as ProductionModule], unitId))[0];
}

export async function loadModule(supabase: Supabase, unitId: string, id: string) {
  const { data } = await supabase.from("om_production_modules").select(MODULE_SELECT).eq("id", id).eq("business_unit_id", unitId).maybeSingle();
  if (!data) return null;
  return (await withSummaries(supabase, [data as ProductionModule], unitId))[0];
}

export async function loadProjectModules(supabase: Supabase, unitId: string, projectId: string) {
  const { data } = await supabase
    .from("om_production_modules")
    .select(MODULE_SELECT)
    .eq("project_id", projectId)
    .eq("business_unit_id", unitId)
    .order("module_number");
  return withSummaries(supabase, (data ?? []) as ProductionModule[], unitId);
}

export type SoldLine = { id: string; line_position: number; description: string; quantity: number; modules_created: number };

/** Lo vendido en la cotización del proyecto (vacío si el proyecto se creó sin cotización). */
export async function loadProjectSoldLines(supabase: Supabase, projectId: string): Promise<SoldLine[]> {
  const { data, error } = await supabase.rpc("om_production_project_lines", { p_project: projectId });
  if (error) {
    console.error("[production] líneas vendidas", error.message);
    return [];
  }
  return ((data ?? []) as SoldLine[]).map((l) => ({ ...l, quantity: Number(l.quantity), modules_created: Number(l.modules_created) }));
}

/** Módulos activos de la unidad (los anulados no aparecen). */
export async function loadActiveModules(supabase: Supabase, unitId: string) {
  const { data } = await supabase
    .from("om_production_modules")
    .select(MODULE_SELECT)
    .eq("business_unit_id", unitId)
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(200);
  return withSummaries(supabase, (data ?? []) as ProductionModule[], unitId);
}

export type Operator = { id: string; name: string; role_name: string };

/** Personas de la unidad que pueden marcar producción (solo para quien asigna). */
export async function loadOperators(supabase: Supabase): Promise<Operator[]> {
  const { data, error } = await supabase.rpc("om_production_operators");
  if (error) {
    console.error("[production] operadores", error.message);
    return [];
  }
  return (data ?? []) as Operator[];
}

/** Módulos activos asignados a la persona (los terminados no aparecen). */
export async function loadMyAssignedModules(supabase: Supabase, unitId: string, profileId: string) {
  const { data: rows } = await supabase
    .from("om_production_assignments")
    .select("module_id")
    .eq("profile_id", profileId)
    .eq("business_unit_id", unitId)
    .is("removed_at", null);
  const ids = [...new Set((rows ?? []).map((r) => r.module_id as string))];
  if (!ids.length) return [];
  const { data } = await supabase
    .from("om_production_modules")
    .select(MODULE_SELECT)
    .in("id", ids)
    .eq("status", "active")
    .order("created_at");
  const modules = await withSummaries(supabase, (data ?? []) as ProductionModule[], unitId);
  return modules.filter((m) => m.summary.status !== "done");
}
