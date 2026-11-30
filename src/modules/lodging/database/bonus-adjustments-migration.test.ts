import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("supabase/migrations/20261130232849_lodging_bonus_adjustments.sql", "utf8");

describe("migración: correcciones del bono", () => {
  it("va en una transacción, con RLS, grants explícitos, auditoría e índices", () => {
    expect(sql.trim().startsWith("begin;")).toBe(true);
    expect(sql.trim().endsWith("commit;")).toBe(true);
    expect(sql).toContain("alter table public.lodging_bonus_adjustments enable row level security");
    expect(sql).toContain("revoke all on public.lodging_bonus_adjustments from public,anon,authenticated");
    expect(sql).toContain("grant select on public.lodging_bonus_adjustments to authenticated");
    expect(sql).toContain("audit_row_change()");
    expect(sql).toContain("lodging_bonus_adjustments_month_idx");
    expect(sql).toContain("lodging_bonus_adjustments_order_uidx");
  });

  it("solo administración registra y anula, con motivo, y nunca se borra", () => {
    expect(sql.match(/has_permission\('kpis\.bonus\.manage'\)/g)?.length).toBe(2);
    expect(sql).toContain("security definer set search_path=''");
    expect(sql).toContain("revoke execute on function public.lodging_record_bonus_adjustment(date,jsonb) from public,anon");
    expect(sql).toContain("revoke execute on function public.lodging_void_bonus_adjustment(uuid,text) from public,anon");
    expect(sql).toContain("El motivo debe tener entre 3 y 300 caracteres");
    expect(sql).not.toMatch(/delete from public\.lodging_bonus_adjustments/);
    expect(sql).toContain("voided_at");
  });

  it("valida el tipo, el monto del premio y el mes", () => {
    expect(sql).toContain("kind in('order_met','extra_award')");
    expect(sql).toContain("El mes debe ser el primer dia");
    expect(sql).toContain("El monto debe ser un entero entre 1 y 5.000.000");
  });
});
