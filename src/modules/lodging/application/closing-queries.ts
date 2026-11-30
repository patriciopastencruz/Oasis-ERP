import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  addDays,
  executiveHistoryStart,
  type ClosingExpense,
  type ClosingHistoryRow,
  type ClosingMetrics,
  type DailyClosing,
} from "../domain/daily-closing";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

const closingColumns =
  "id,closing_date,status,metrics,total_rooms,occupied_rooms,occupancy_pct,average_rate,cash_received,transfer_received,card_received,airbnb_received,other_received,total_received,pending_amount,expense_total,net_result,version,reported_problems,items_to_replenish,observations,issued_at,email_sent_at,email_recipients,business_unit_id,issuer:profiles!lodging_daily_closings_issued_by_fkey(first_name,last_name)";

type Row = DailyClosing & {
  business_unit_id: string;
  issuer: { first_name: string; last_name: string } | { first_name: string; last_name: string }[] | null;
};

function toClosing(row: Row) {
  const issuer = Array.isArray(row.issuer) ? row.issuer[0] : row.issuer;
  const numeric = [
    "total_rooms",
    "occupied_rooms",
    "occupancy_pct",
    "average_rate",
    "cash_received",
    "transfer_received",
    "card_received",
    "airbnb_received",
    "other_received",
    "total_received",
    "pending_amount",
    "expense_total",
    "net_result",
  ] as const;
  const closing = { ...row } as DailyClosing & { business_unit_id: string };
  for (const key of numeric) closing[key] = Number(row[key] ?? 0);
  return {
    closing,
    issuedBy: issuer ? `${issuer.first_name} ${issuer.last_name}` : null,
  };
}

const santiagoDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit" });

/**
 * Cobrado por día (neto de devoluciones) según los pagos confirmados hoy, igual que cuenta el cierre diario.
 * A diferencia de los cierres emitidos, no arrastra pagos que se anularon o se corrigieron después.
 */
export async function liveReceivedByDay(supabase: Supabase, unitId: string, from: string, to: string) {
  const out: Record<string, number> = {};
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from("lodging_reservation_payments")
      .select("paid_at,amount,type")
      .eq("business_unit_id", unitId)
      .eq("status", "confirmed")
      .gte("paid_at", `${addDays(from, -1)}T00:00:00Z`)
      .lt("paid_at", `${addDays(to, 2)}T00:00:00Z`)
      .order("paid_at")
      .order("id")
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    for (const p of data ?? []) {
      const day = santiagoDay.format(new Date(p.paid_at as string));
      if (day < from || day > to) continue;
      out[day] = (out[day] ?? 0) + (p.type === "refund" ? -Number(p.amount) : Number(p.amount));
    }
    if ((data?.length ?? 0) < pageSize) break;
  }
  return out;
}

export async function loadClosing(supabase: Supabase, id: string) {
  const { data, error } = await supabase
    .from("lodging_daily_closings")
    .select(closingColumns)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { data: expenses, error: expenseError } = await supabase
    .from("lodging_daily_closing_expenses")
    .select("description,amount,payment_method,category_id,lodging_finance_categories(name)")
    .eq("closing_id", id)
    .is("deleted_at", null)
    .order("created_at");
  if (expenseError) throw expenseError;
  const row = data as unknown as Row;
  // Cierres emitidos previos: alimentan la tendencia de 7 días y el mes a la fecha.
  const { data: history, error: historyError } = await supabase
    .from("lodging_daily_closings")
    .select("closing_date,total_received,expense_total,occupied_rooms,total_rooms,average_rate")
    .eq("business_unit_id", row.business_unit_id)
    .eq("status", "issued")
    .gte("closing_date", executiveHistoryStart(row.closing_date))
    .lte("closing_date", addDays(row.closing_date, -1))
    .order("closing_date");
  if (historyError) throw historyError;
  const live = await liveReceivedByDay(supabase, row.business_unit_id, executiveHistoryStart(row.closing_date), row.closing_date);
  // Sin permiso para ver pagos la consulta vuelve vacía: ahí se mantienen los montos de los cierres emitidos.
  const liveReceived = Object.keys(live).length ? live : undefined;
  return {
    ...toClosing(row),
    liveReceived,
    expenses: (expenses ?? []).map((e) => {
      const cat = Array.isArray(e.lodging_finance_categories) ? e.lodging_finance_categories[0] : e.lodging_finance_categories;
      return {
        description: e.description,
        amount: Number(e.amount),
        payment_method: e.payment_method,
        category_id: e.category_id,
        category_name: (cat as { name?: string } | null)?.name ?? null,
      };
    }) as ClosingExpense[],
    history: (history ?? []).map((h) => ({
      closing_date: h.closing_date,
      total_received: Number(h.total_received),
      expense_total: Number(h.expense_total),
      occupied_rooms: Number(h.occupied_rooms),
      total_rooms: Number(h.total_rooms),
      average_rate: Number(h.average_rate),
    })) as ClosingHistoryRow[],
  };
}

export async function findClosingId(supabase: Supabase, unitId: string, date: string) {
  const { data } = await supabase
    .from("lodging_daily_closings")
    .select("id")
    .eq("business_unit_id", unitId)
    .eq("closing_date", date)
    .maybeSingle();
  return data?.id as string | undefined;
}

/** Gastos ingresados en el módulo Gastos para el día (no anulados): son los que cuenta el cierre diario. */
export async function declaredDayExpenses(supabase: Supabase, unitId: string, date: string) {
  const { data, error } = await supabase
    .from("lodging_expenses")
    .select("id,description,amount,payment_method,lodging_finance_categories(name)")
    .eq("business_unit_id", unitId)
    .eq("expense_date", date)
    .is("voided_at", null)
    .order("created_at");
  if (error) throw error;
  return (data ?? []).map((e) => {
    const category = Array.isArray(e.lodging_finance_categories) ? e.lodging_finance_categories[0] : e.lodging_finance_categories;
    return {
      id: e.id as string,
      description: e.description as string,
      amount: Number(e.amount),
      payment_method: e.payment_method as string,
      category: (category?.name as string | undefined) ?? null,
    };
  });
}

export async function liveMetrics(supabase: Supabase, unitId: string, date: string) {
  const { data, error } = await supabase.rpc("lodging_closing_metrics", {
    target_unit: unitId,
    target_date: date,
  });
  if (error) throw error;
  return data as ClosingMetrics;
}

export async function listRecentClosings(supabase: Supabase, unitId: string, limit = 15) {
  const { data, error } = await supabase
    .from("lodging_daily_closings")
    .select("id,closing_date,status,total_received,expense_total,occupancy_pct,email_sent_at")
    .eq("business_unit_id", unitId)
    .order("closing_date", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}
