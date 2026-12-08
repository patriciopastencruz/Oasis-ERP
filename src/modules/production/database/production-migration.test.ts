import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(resolve(process.cwd(), "supabase/migrations/20261208200625_om_production_tracking.sql"), "utf8");
const TABLES = [
  "om_production_routes",
  "om_production_route_stages",
  "om_production_holidays",
  "om_production_modules",
  "om_production_stages",
  "om_production_events",
  "om_production_assignments",
];

describe("control de producción de Oasis Modulares", () => {
  it("va en una transacción y crea permisos y el rol de operador", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    for (const key of ["production.view", "production.work", "production.approve", "production.manage"]) expect(sql).toContain(`'${key}'`);
    expect(sql).toContain("'production_operator','Operador de producción'");
    expect(sql).toContain("(r.key='foreman' and p.key in('production.view','production.work','production.approve'))");
  });

  it("todas las tablas tienen company_id, business_unit_id, RLS de solo lectura y auditoría", () => {
    for (const table of TABLES) {
      expect(sql).toContain(`create table public.${table}(`);
      expect(sql).toContain(`alter table public.${table} enable row level security;`);
      expect(sql).toMatch(new RegExp(`create trigger audit_${table} after insert or update`));
    }
    expect(sql.match(/foreign key\(company_id,business_unit_id\) references public\.business_units\(company_id,id\)/g)?.length).toBe(7);
    expect(sql).not.toMatch(/grant (insert|update|delete)[^;]*to authenticated/);
    expect(sql.match(/public\.can_access_unit\(company_id,business_unit_id\) and public\.om_production_can_read\(\)/g)?.length).toBe(7);
  });

  it("carga los tiempos del procedimiento de fabricación", () => {
    expect(sql).toContain("('A',7,'Techado',0.5)");
    expect(sql).toContain("('C',2,'Metalcon, volcanita y siding',4.0)");
    expect(sql).toContain("('D','Tipo D — Bodega','module',false,4)");
    expect(sql).toContain("('BANO',4,'Baño: puesta en marcha y correcciones',1.0)");
  });

  it("las marcas usan el QR, la hora del servidor y el orden de etapas con V°B°", () => {
    expect(sql).toContain("where qr_token=p_token and business_unit_id=u.id for update");
    expect(sql).toContain("Esa etapa ya no es la etapa en curso del modulo");
    expect(sql).toContain("public.om_production_stage_status(s.id)<>'approved'");
    expect(sql).toContain("p_action in('approve','observe') and not public.has_permission('production.approve')");
    expect(sql).toMatch(/occurred_at timestamptz not null default now\(\)/);
    expect(sql).not.toMatch(/p_payload->>'occurred_at'/);
  });

  it("los módulos se amarran a lo vendido en la cotización del propio proyecto", () => {
    expect(sql).toContain("quotation_line_id uuid references public.om_quotation_lines(id) on delete set null");
    expect(sql).toContain("ln.quotation_id<>pr.quotation_id then raise exception 'Esa linea no pertenece a la cotizacion del proyecto'");
    expect(sql).toContain("'production.stage_stopped.review_assigned','Etapa detenida: '||m.code");
    expect(sql).toContain("'production.stage_finished.review_assigned','Etapa terminada, falta V°B°: '||m.code");
    expect(sql).toContain("v_short:=btrim((regexp_split_to_array(btrim(ln.description),'\\s+[—–]\\s+'))[1]);");
    expect(sql).toContain("create function public.om_production_project_lines(p_project uuid)");
  });

  it("solo se asigna a operadores de producción y se avisa al asignado", () => {
    expect(sql).toContain("k.key='production.work'");
    expect(sql).toContain("Esa persona no es operador de produccion en la unidad");
    expect(sql).toContain("'production.module_assigned','Te asignaron un módulo'");
    expect(sql).toContain("set removed_at=now(),removed_by=me");
  });

  it("solo se detiene por material, clima o ausencia, con explicación", () => {
    expect(sql).toContain("reason is null or reason in('material','clima','ausencia')");
    expect(sql).toContain("Explica la detencion");
  });

  it("las correcciones no borran: anulan la marca y crean otra en orden", () => {
    expect(sql).toContain("set voided_at=now(),voided_by=me,void_reason='Corregida: '||v_reason");
    expect(sql).toContain("La hora corregida debe quedar despues de la marca anterior");
    expect(sql).not.toMatch(/delete from public\.om_production_(events|modules|stages)/);
  });

  it("las funciones internas no se exponen", () => {
    expect(sql).toContain(
      "revoke execute on function public.om_production_stage_status(uuid),public.om_production_current_stage(uuid) from public,anon,authenticated;",
    );
    expect(sql.match(/security definer set search_path=''/g)?.length).toBe(12);
  });
});

const alerts = readFileSync(resolve(process.cwd(), "supabase/migrations/20261208210526_om_production_email_alerts.sql"), "utf8");

describe("correos de producción solo para quien tiene production.email_alerts", () => {
  it("crea el permiso, lo da a Superadministrador y envía correo solo a ellos", () => {
    expect(alerts.trimStart().startsWith("begin;")).toBe(true);
    expect(alerts.trimEnd().endsWith("commit;")).toBe(true);
    expect(alerts).toContain("('production.email_alerts','production',");
    expect(alerts).toContain("where r.key='superadmin' and p.key='production.email_alerts'");
    expect(alerts).toContain("k.key='production.email_alerts' and k.active) then '.review_assigned' else '' end");
    expect(alerts).toContain("revoke execute on function public.om_production_notify(public.business_units,uuid,text,text,text,uuid) from public,anon,authenticated;");
    expect(alerts).toContain("perform public.om_production_notify(u,me,'production.stage_finished',");
    expect(alerts).toContain("perform public.om_production_notify(u,me,'production.stage_stopped',");
    expect(alerts).not.toContain("om_supply_notify");
  });
});
