import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MonthlySummary } from "@/modules/sales/closing/domain/closing";

export type MonthlyClosingRow = {
  month: string;
  status: "closed" | "reopened";
  snapshot: MonthlySummary;
  notes: string | null;
  closed_at: string;
  reopened_at: string | null;
  reopen_reason: string | null;
  closer: { first_name?: string; last_name?: string } | null;
};

/** Cierre guardado del mes (si existe) y el resumen: la foto si está cerrado, en vivo si no. */
export async function loadMonth(supabase: SupabaseClient, unitId: string, month: string) {
  const { data: closing } = await supabase
    .from("om_monthly_closings")
    .select(
      "month,status,snapshot,notes,closed_at,reopened_at,reopen_reason,closer:profiles!om_monthly_closings_closed_by_fkey(first_name,last_name)",
    )
    .eq("business_unit_id", unitId)
    .eq("month", `${month}-01`)
    .maybeSingle();
  const row = closing as unknown as MonthlyClosingRow | null;
  if (row?.status === "closed") return { closing: row, summary: row.snapshot, error: null };
  const { data, error } = await supabase.rpc("om_monthly_summary", {
    target_unit: unitId,
    target_month: `${month}-01`,
  });
  return { closing: row, summary: data as MonthlySummary | null, error: error?.message ?? null };
}

/** Último mes cerrado, para abrir por defecto el que sigue pendiente. */
export async function lastClosedMonth(supabase: SupabaseClient, unitId: string) {
  const { data } = await supabase
    .from("om_monthly_closings")
    .select("month")
    .eq("business_unit_id", unitId)
    .eq("status", "closed")
    .order("month", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? String(data.month).slice(0, 7) : null;
}

/** Proyectos a los que se les puede registrar un cobro (no cancelados). */
export async function collectableProjects(supabase: SupabaseClient, companyId: string, unitId: string) {
  const { data } = await supabase
    .from("om_projects")
    .select("id,project_number,name,client_company,status")
    .eq("company_id", companyId)
    .eq("business_unit_id", unitId)
    .is("deleted_at", null)
    .neq("status", "cancelled")
    .order("created_at", { ascending: false });
  return (data ?? []) as {
    id: string;
    project_number: string | null;
    name: string;
    client_company: string;
    status: string;
  }[];
}
