import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const dir = resolve(process.cwd(), "supabase/migrations");
const file = readdirSync(dir).find((f) => f.endsWith("_om_monthly_closing.sql"));
const sql = file ? readFileSync(resolve(dir, file), "utf8") : "";

describe("cierre mensual de Oasis Modulares", () => {
  it("existe la migración y va en una transacción", () => {
    expect(file).toBeDefined();
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
  });

  it("crea las tablas con RLS, grants de solo lectura y auditoría", () => {
    for (const table of ["om_general_expenses", "om_project_collections", "om_monthly_closings"]) {
      expect(sql).toContain(`create table public.${table}`);
      expect(sql).toContain(`alter table public.${table} enable row level security`);
      expect(sql).toContain(`create trigger audit_${table}`);
    }
    expect(sql).toContain("grant select on public.om_general_expenses,public.om_project_collections,public.om_monthly_closings to authenticated");
    expect(sql).toContain("unique(business_unit_id,month)");
  });

  it("reconoce por proyecto entregado y deja lo abierto como obra en curso", () => {
    expect(sql).toContain("status='done' and actual_end_date>=m_start and actual_end_date<m_next");
    expect(sql).toContain("not (status='done' and actual_end_date<=m_end)");
    expect(sql).toContain("net_income-prev_income as income,cost_total-prev_cost as cost");
  });

  it("no cierra el mes en curso ni acepta cambios en un mes cerrado", () => {
    expect(sql).toContain("raise exception 'El mes todavia no termina'");
    expect(sql).toContain("raise exception 'Ese mes ya esta cerrado'");
    expect(sql).toContain("raise exception 'Primero reabre los meses posteriores'");
  });

  it("protege cada función con permiso y unidad", () => {
    expect(sql).toContain("has_permission('sales.closing.view')");
    expect(sql).toContain("has_permission('sales.closing.manage')");
    expect(sql).toContain("has_permission('sales.closing.close')");
    expect(sql).toContain("public.om_closing_assert_unit(");
    expect(sql).not.toMatch(/delete from public\.om_(general_expenses|project_collections|monthly_closings)/);
  });
});
