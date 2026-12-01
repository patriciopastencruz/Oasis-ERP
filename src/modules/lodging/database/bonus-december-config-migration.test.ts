import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("supabase/migrations/20261130235420_lodging_bonus_december_config.sql", "utf8");

describe("migración: metas del bono con vigencia (diciembre de 2026)", () => {
  it("va en una transacción, con RLS, grants explícitos, auditoría e índices", () => {
    expect(sql.trim().startsWith("begin;")).toBe(true);
    expect(sql.trim().endsWith("commit;")).toBe(true);
    expect(sql).toContain("alter table public.lodging_bonus_period_config enable row level security");
    expect(sql).toContain("revoke all on public.lodging_bonus_period_config from public,anon,authenticated");
    expect(sql).toContain("grant select on public.lodging_bonus_period_config to authenticated");
    expect(sql).toContain("audit_row_change()");
    expect(sql).toContain("lodging_bonus_period_config_company_idx");
    expect(sql).toContain("unique(business_unit_id,effective_from)");
  });

  it("la vigencia empieza el 1 de diciembre y no toca noviembre", () => {
    expect(sql).toContain("date '2026-12-01'");
    expect(sql).not.toMatch(/2026-11/);
    expect(sql).toContain('"occupancy":15,"adr":25,"booking":25,"survey":5,"inspections":5,"order":15');
    expect(sql).toContain("closing_deadline_hour");
  });

  it("las mejoras (opcional) se aprueban con una corrección más, sin borrar nada", () => {
    expect(sql).toContain("'improvements_met'");
    expect(sql).toContain("has_permission('kpis.bonus.manage')");
    expect(sql).not.toMatch(/delete from public\.lodging_bonus/);
  });
});
