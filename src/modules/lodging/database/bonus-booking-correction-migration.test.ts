import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("supabase/migrations/20270102140057_lodging_bonus_booking_correction.sql", "utf8");

describe("migración: corrección del puntaje de Booking", () => {
  it("va en una transacción y agrega booking_met con una sola vigente por hostal y mes", () => {
    expect(sql.trim().startsWith("begin;")).toBe(true);
    expect(sql.trim().endsWith("commit;")).toBe(true);
    expect(sql).toContain("kind in('order_met','improvements_met','booking_met','extra_award')");
    expect(sql).toContain("create unique index lodging_bonus_adjustments_unit_kind_uidx");
  });

  it("solo administración la registra, con motivo, y no borra nada", () => {
    expect(sql).toContain("has_permission('kpis.bonus.manage')");
    expect(sql).toContain("security definer set search_path=''");
    expect(sql).toContain("revoke execute on function public.lodging_record_bonus_adjustment(date,jsonb) from public,anon");
    expect(sql).not.toMatch(/delete from public\.lodging_bonus/);
  });
});
