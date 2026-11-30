import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("supabase/migrations/20261130211514_lodging_payment_method_change.sql", "utf8");

describe("migración: cambiar el medio de un pago", () => {
  it("va en una transacción, con permiso, acceso al hostal y sin ejecución pública", () => {
    expect(sql.trim().startsWith("begin;")).toBe(true);
    expect(sql.trim().endsWith("commit;")).toBe(true);
    expect(sql).toContain("security definer set search_path=''");
    expect(sql).toContain("has_permission('lodging.payments.manage')");
    expect(sql).toContain("can_access_unit(p.company_id, p.business_unit_id)");
    expect(sql).toContain("revoke execute on function public.lodging_change_payment_method(uuid, text, text) from public, anon");
    expect(sql).toContain("grant execute on function public.lodging_change_payment_method(uuid, text, text) to authenticated");
  });

  it("valida el medio, exige motivo, solo pagos confirmados y deja auditoría", () => {
    expect(sql).toContain("('transfer','cash','card','booking','airbnb','company','other')");
    expect(sql).toContain("Indica el motivo del cambio");
    expect(sql).toContain("Solo se cambia el medio de un pago confirmado");
    expect(sql).toContain("El pago ya tiene ese medio");
    expect(sql).toContain("'lodging_payment_method_changed'");
    expect(sql).toMatch(/insert into public\.audit_logs[\s\S]*old_data[\s\S]*new_data/);
  });

  it("un cierre diario emitido solo lo cambia quien puede anular pagos; un mes cerrado no se cambia", () => {
    expect(sql).toMatch(/c\.status = 'issued'\)\s*and not public\.has_permission\('lodging\.payments\.void'\)/);
    expect(sql).toContain("El cierre mensual de ese mes ya esta cerrado");
  });

  it("la suma de pagos por comprobante se lee con los permisos de quien consulta", () => {
    expect(sql).toMatch(/lodging_receipt_share_totals[\s\S]*security invoker/);
    expect(sql).toContain("revoke execute on function public.lodging_receipt_share_totals(uuid, text[]) from public, anon");
    expect(sql).not.toMatch(/delete from public\.lodging_reservation_payments/);
  });
});
