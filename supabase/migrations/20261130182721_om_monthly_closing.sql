begin;
-- Cierre mensual de gestion de Oasis Modulares. Los proyectos duran
-- semanas y cruzan de un mes a otro, asi que el resultado se reconoce
-- por proyecto entregado: la venta neta y todo el costo de un proyecto
-- entran al mes de su fecha real de termino (actual_end_date). Lo
-- gastado en proyectos abiertos queda como obra en curso y no toca el
-- resultado. Un proyecto cancelado lleva su costo al mes en que se
-- cancela. Los gastos generales (no asociados a un proyecto) van al mes
-- de su fecha. Los cobros a clientes son caja: se muestran aparte, con
-- IVA, y no cambian el resultado.
-- Cerrar un mes guarda una fotografia (snapshot). Si un proyecto ya
-- reconocido en un mes cerrado se reabre y se vuelve a entregar, el mes
-- nuevo reconoce solo la diferencia contra lo ya cerrado.

insert into public.permissions(key,module,description) values
 ('sales.closing.view','sales','Ver el cierre mensual de Oasis Modulares'),
 ('sales.closing.manage','sales','Registrar gastos generales y cobros de clientes de Oasis Modulares'),
 ('sales.closing.close','sales','Cerrar y reabrir el cierre mensual de Oasis Modulares')
on conflict(key) do update set description=excluded.description,active=true;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key in('superadmin','administrator','general_manager','area_manager','operations_manager','finance_manager') and p.key like 'sales.closing.%'
on conflict do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key='administrative' and p.key in('sales.closing.view','sales.closing.manage')
on conflict do nothing;

-- ---------- Gastos generales: lo que no pertenece a un proyecto ----------
create table public.om_general_expenses(
 id uuid primary key default gen_random_uuid(),company_id uuid not null,business_unit_id uuid not null,
 expense_date date not null,
 category text not null check(category in('sueldos','arriendo','servicios_basicos','vehiculos','combustible','herramientas','marketing','administracion','impuestos_patentes','otros')),
 description text not null check(length(btrim(description))>0),
 supplier_name text,
 document_type text not null check(document_type in('boleta','factura','boleta_honorarios','factura_exenta','liquidacion_sueldo','sin_documento','otro')),
 document_number text,
 is_exempt boolean not null default false,
 net_amount numeric(14,2) not null check(net_amount>0),
 iva_amount numeric(14,2) not null default 0 check(iva_amount>=0),
 total_amount numeric(14,2) not null default 0 check(total_amount>=0),
 payment_method text,
 status text not null default 'active' check(status in('active','voided')),
 voided_at timestamptz,voided_by uuid references public.profiles(id),void_reason text,
 created_at timestamptz not null default now(),created_by uuid not null references public.profiles(id),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 check(status<>'voided' or (voided_at is not null and void_reason is not null))
);
create index om_general_expenses_month_idx on public.om_general_expenses(business_unit_id,expense_date) where status='active';
-- Mismo calculo de IVA en servidor que los gastos de proyecto.
create trigger om_general_expenses_calc_totals before insert or update of net_amount,is_exempt on public.om_general_expenses for each row execute function public.om_calc_project_expense_totals();
create trigger audit_om_general_expenses after insert or update on public.om_general_expenses for each row execute function public.audit_row_change();

-- ---------- Cobros a clientes (caja, con IVA) ----------
create table public.om_project_collections(
 id uuid primary key default gen_random_uuid(),company_id uuid not null,business_unit_id uuid not null,
 project_id uuid not null references public.om_projects(id),
 collection_date date not null,
 kind text not null check(kind in('anticipo','estado_pago','saldo')),
 amount numeric(14,2) not null check(amount>0),
 payment_method text not null check(payment_method in('transferencia','efectivo','cheque','tarjeta','otro')),
 document_number text,
 notes text,
 status text not null default 'active' check(status in('active','voided')),
 voided_at timestamptz,voided_by uuid references public.profiles(id),void_reason text,
 created_at timestamptz not null default now(),created_by uuid not null references public.profiles(id),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 check(status<>'voided' or (voided_at is not null and void_reason is not null))
);
create index om_project_collections_project_idx on public.om_project_collections(project_id) where status='active';
create index om_project_collections_month_idx on public.om_project_collections(business_unit_id,collection_date) where status='active';
create trigger audit_om_project_collections after insert or update on public.om_project_collections for each row execute function public.audit_row_change();

-- ---------- Cierres ----------
create table public.om_monthly_closings(
 id uuid primary key default gen_random_uuid(),company_id uuid not null,business_unit_id uuid not null,
 month date not null check(month=date_trunc('month',month)::date),
 status text not null check(status in('closed','reopened')),
 snapshot jsonb not null,
 notes text,
 closed_at timestamptz not null,closed_by uuid not null references public.profiles(id),
 reopened_at timestamptz,reopened_by uuid references public.profiles(id),reopen_reason text,
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 unique(business_unit_id,month),
 check(status<>'reopened' or reopen_reason is not null)
);
create trigger audit_om_monthly_closings after insert or update on public.om_monthly_closings for each row execute function public.audit_row_change();

alter table public.om_general_expenses enable row level security;
alter table public.om_project_collections enable row level security;
alter table public.om_monthly_closings enable row level security;
create policy om_general_expenses_read on public.om_general_expenses for select to authenticated using(
 public.has_permission('sales.closing.view') and public.can_access_unit(company_id,business_unit_id));
create policy om_project_collections_read on public.om_project_collections for select to authenticated using(
 public.has_permission('sales.closing.view') and public.can_access_unit(company_id,business_unit_id));
create policy om_monthly_closings_read on public.om_monthly_closings for select to authenticated using(
 public.has_permission('sales.closing.view') and public.can_access_unit(company_id,business_unit_id));
-- Toda escritura pasa por las funciones de abajo.
revoke all on public.om_general_expenses,public.om_project_collections,public.om_monthly_closings from anon,authenticated;
grant select on public.om_general_expenses,public.om_project_collections,public.om_monthly_closings to authenticated;
grant all on public.om_general_expenses,public.om_project_collections,public.om_monthly_closings to service_role;

-- ---------- Ayudas ----------
create or replace function public.om_closing_assert_unit(target_unit uuid) returns public.business_units language plpgsql stable security definer set search_path='' as $$
declare unit public.business_units;
begin
 select * into unit from public.business_units where id=target_unit and code='OM' and deleted_at is null;
 if unit.id is null or not public.can_access_unit(unit.company_id,unit.id) then raise exception 'Unidad no autorizada'; end if;
 return unit;
end $$;
revoke execute on function public.om_closing_assert_unit(uuid) from public,anon;
grant execute on function public.om_closing_assert_unit(uuid) to authenticated;

create or replace function public.om_month_is_closed(target_unit uuid,target_date date) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.om_monthly_closings where business_unit_id=target_unit and month=date_trunc('month',target_date)::date and status='closed');
$$;
revoke execute on function public.om_month_is_closed(uuid,date) from public,anon;
grant execute on function public.om_month_is_closed(uuid,date) to authenticated;

-- ---------- Gastos generales ----------
create or replace function public.om_create_general_expense(target_unit uuid,payload jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); unit public.business_units; v_date date; v_net numeric; v_id uuid;
 today date:=(now() at time zone 'America/Santiago')::date;
begin
 if not public.has_permission('sales.closing.manage') then raise exception 'Sin autorizacion'; end if;
 unit:=public.om_closing_assert_unit(target_unit);
 v_date:=nullif(payload->>'expense_date','')::date;
 if v_date is null then raise exception 'Indica la fecha del gasto'; end if;
 if v_date>today then raise exception 'La fecha del gasto no puede ser futura'; end if;
 if public.om_month_is_closed(unit.id,v_date) then raise exception 'Ese mes ya esta cerrado'; end if;
 v_net:=nullif(payload->>'net_amount','')::numeric;
 if v_net is null or v_net<=0 then raise exception 'El monto neto debe ser mayor que cero'; end if;
 if nullif(btrim(payload->>'description'),'') is null then raise exception 'El gasto requiere una descripcion'; end if;
 insert into public.om_general_expenses(company_id,business_unit_id,expense_date,category,description,supplier_name,document_type,document_number,is_exempt,net_amount,payment_method,created_by)
 values(unit.company_id,unit.id,v_date,payload->>'category',btrim(payload->>'description'),nullif(btrim(payload->>'supplier_name'),''),
  coalesce(nullif(payload->>'document_type',''),'sin_documento'),nullif(btrim(payload->>'document_number'),''),
  -- Solo la factura trae IVA recuperable; en lo demas el monto ingresado es el costo.
  coalesce(nullif(payload->>'document_type',''),'sin_documento')<>'factura',round(v_net),nullif(btrim(payload->>'payment_method'),''),me)
 returning id into v_id;
 return v_id;
end $$;
revoke execute on function public.om_create_general_expense(uuid,jsonb) from public,anon;
grant execute on function public.om_create_general_expense(uuid,jsonb) to authenticated;

create or replace function public.om_void_general_expense(target_expense uuid,reason text) returns void language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); e public.om_general_expenses;
begin
 if not public.has_permission('sales.closing.manage') then raise exception 'Sin autorizacion'; end if;
 select * into e from public.om_general_expenses where id=target_expense for update;
 if e.id is null then raise exception 'Gasto no encontrado'; end if;
 perform public.om_closing_assert_unit(e.business_unit_id);
 if e.status='voided' then raise exception 'El gasto ya esta anulado'; end if;
 if public.om_month_is_closed(e.business_unit_id,e.expense_date) then raise exception 'Ese mes ya esta cerrado'; end if;
 if nullif(btrim(reason),'') is null then raise exception 'Debes indicar el motivo de anulacion'; end if;
 update public.om_general_expenses set status='voided',voided_at=now(),voided_by=me,void_reason=btrim(reason) where id=e.id;
end $$;
revoke execute on function public.om_void_general_expense(uuid,text) from public,anon;
grant execute on function public.om_void_general_expense(uuid,text) to authenticated;

-- ---------- Cobros ----------
create or replace function public.om_create_project_collection(payload jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); p public.om_projects; v_date date; v_amount numeric; v_id uuid;
 today date:=(now() at time zone 'America/Santiago')::date;
begin
 if not public.has_permission('sales.closing.manage') then raise exception 'Sin autorizacion'; end if;
 select * into p from public.om_projects where id=nullif(payload->>'project_id','')::uuid and deleted_at is null;
 if p.id is null then raise exception 'Proyecto no encontrado'; end if;
 perform public.om_closing_assert_unit(p.business_unit_id);
 if p.status='cancelled' then raise exception 'El proyecto esta cancelado'; end if;
 v_date:=nullif(payload->>'collection_date','')::date;
 if v_date is null then raise exception 'Indica la fecha del cobro'; end if;
 if v_date>today then raise exception 'La fecha del cobro no puede ser futura'; end if;
 if public.om_month_is_closed(p.business_unit_id,v_date) then raise exception 'Ese mes ya esta cerrado'; end if;
 v_amount:=nullif(payload->>'amount','')::numeric;
 if v_amount is null or v_amount<=0 then raise exception 'El monto debe ser mayor que cero'; end if;
 insert into public.om_project_collections(company_id,business_unit_id,project_id,collection_date,kind,amount,payment_method,document_number,notes,created_by)
 values(p.company_id,p.business_unit_id,p.id,v_date,payload->>'kind',round(v_amount),payload->>'payment_method',
  nullif(btrim(payload->>'document_number'),''),nullif(btrim(payload->>'notes'),''),me)
 returning id into v_id;
 return v_id;
end $$;
revoke execute on function public.om_create_project_collection(jsonb) from public,anon;
grant execute on function public.om_create_project_collection(jsonb) to authenticated;

create or replace function public.om_void_project_collection(target_collection uuid,reason text) returns void language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); c public.om_project_collections;
begin
 if not public.has_permission('sales.closing.manage') then raise exception 'Sin autorizacion'; end if;
 select * into c from public.om_project_collections where id=target_collection for update;
 if c.id is null then raise exception 'Cobro no encontrado'; end if;
 perform public.om_closing_assert_unit(c.business_unit_id);
 if c.status='voided' then raise exception 'El cobro ya esta anulado'; end if;
 if public.om_month_is_closed(c.business_unit_id,c.collection_date) then raise exception 'Ese mes ya esta cerrado'; end if;
 if nullif(btrim(reason),'') is null then raise exception 'Debes indicar el motivo de anulacion'; end if;
 update public.om_project_collections set status='voided',voided_at=now(),voided_by=me,void_reason=btrim(reason) where id=c.id;
end $$;
revoke execute on function public.om_void_project_collection(uuid,text) from public,anon;
grant execute on function public.om_void_project_collection(uuid,text) to authenticated;

-- ---------- Resumen del mes (en vivo) ----------
create or replace function public.om_monthly_summary(target_unit uuid,target_month date) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare unit public.business_units; m_start date:=date_trunc('month',target_month)::date; m_next date; m_end date; result jsonb;
begin
 if not public.has_permission('sales.closing.view') then raise exception 'Sin autorizacion'; end if;
 unit:=public.om_closing_assert_unit(target_unit);
 m_next:=(m_start+interval '1 month')::date; m_end:=m_next-1;
 with prev as (
  -- Lo que meses anteriores ya cerrados reconocieron de cada proyecto.
  select (x->>'project_id')::uuid as project_id,sum((x->>'income')::numeric) as income,sum((x->>'cost')::numeric) as cost
  from public.om_monthly_closings c
  cross join lateral jsonb_array_elements(coalesce(c.snapshot->'delivered','[]'::jsonb)||coalesce(c.snapshot->'cancelled','[]'::jsonb)) x
  where c.business_unit_id=unit.id and c.status='closed' and c.month<m_start
  group by 1
 ), costs as (
  select e.project_id,sum(e.net_amount) as total,coalesce(sum(e.net_amount) filter(where e.expense_date<=m_end),0) as to_date
  from public.om_project_expenses e where e.business_unit_id=unit.id and e.status='active' group by 1
 ), coll as (
  select c.project_id,coalesce(sum(c.amount) filter(where c.collection_date<=m_end),0) as to_date
  from public.om_project_collections c where c.business_unit_id=unit.id and c.status='active' group by 1
 ), projects as (
  select p.*,(p.cancelled_at at time zone 'America/Santiago')::date as cancelled_date,
   coalesce(pr.income,0) as prev_income,coalesce(pr.cost,0) as prev_cost,pr.project_id is not null as recognized_before,
   -- Los proyectos creados a mano no guardan total con IVA: se estima desde el neto.
   coalesce(nullif(p.total_commercial,0),round(p.net_income*1.19)) as total_with_iva,
   coalesce(co.total,0) as cost_total,coalesce(co.to_date,0) as cost_to_date,coalesce(cl.to_date,0) as collected
  from public.om_projects p
  left join prev pr on pr.project_id=p.id left join costs co on co.project_id=p.id left join coll cl on cl.project_id=p.id
  where p.business_unit_id=unit.id and p.deleted_at is null
 ), delivered as (
  select id as project_id,project_number,name,client_company,actual_end_date as date,
   net_income-prev_income as income,cost_total-prev_cost as cost,recognized_before as adjustment,total_with_iva,collected
  from projects where status='done' and actual_end_date>=m_start and actual_end_date<m_next
 ), cancelled as (
  select id as project_id,project_number,name,client_company,cancelled_date as date,
   -prev_income as income,cost_total-prev_cost as cost,recognized_before as adjustment,cancellation_reason
  from projects where status='cancelled' and cancelled_date>=m_start and cancelled_date<m_next
 ), wip as (
  -- Estado al cierre: si se entrego o cancelo despues, se informa esa fecha.
  select id as project_id,project_number,name,client_company,status,
   case when status='done' then actual_end_date end as delivered_on,case when status='cancelled' then cancelled_date end as cancelled_on,
   coalesce(actual_start_date,estimated_start_date) as start_date,
   estimated_end_date,net_income,cost_to_date as cost,total_with_iva,collected
  from projects
  where (created_at at time zone 'America/Santiago')::date<=m_end
   and not (status='done' and actual_end_date<=m_end)
   and not (status='cancelled' and cancelled_date<=m_end)
 ), receivable as (
  select coalesce(sum(greatest(total_with_iva-collected,0)),0) as amount
  from projects where status='done' and actual_end_date<=m_end
 ), general as (
  select * from public.om_general_expenses where business_unit_id=unit.id and status='active' and expense_date>=m_start and expense_date<m_next
 ), month_collections as (
  select c.*,p.project_number,p.name as project_name,p.client_company
  from public.om_project_collections c join public.om_projects p on p.id=c.project_id
  where c.business_unit_id=unit.id and c.status='active' and c.collection_date>=m_start and c.collection_date<m_next
 ), t as (
  select
   coalesce((select sum(income) from delivered),0)+coalesce((select sum(income) from cancelled),0) as sales,
   coalesce((select sum(cost) from delivered),0)+coalesce((select sum(cost) from cancelled),0) as project_costs,
   coalesce((select sum(net_amount) from general),0) as general_expenses,
   coalesce((select sum(cost) from wip),0) as wip,
   coalesce((select sum(amount) from month_collections),0) as collections,
   coalesce((select sum(e.total_amount) from public.om_project_expenses e join public.om_projects p on p.id=e.project_id and p.deleted_at is null
    where e.business_unit_id=unit.id and e.status='active' and e.expense_date>=m_start and e.expense_date<m_next),0)
    +coalesce((select sum(total_amount) from general),0) as payments
 )
 select jsonb_build_object(
  'month',to_char(m_start,'YYYY-MM'),
  'generated_at',now(),
  'delivered',coalesce((select jsonb_agg(to_jsonb(d) order by d.date,d.project_number) from delivered d),'[]'::jsonb),
  'cancelled',coalesce((select jsonb_agg(to_jsonb(c) order by c.date,c.project_number) from cancelled c),'[]'::jsonb),
  'wip',coalesce((select jsonb_agg(to_jsonb(w) order by w.start_date nulls last,w.project_number) from wip w),'[]'::jsonb),
  'general_by_category',coalesce((select jsonb_agg(jsonb_build_object('category',category,'amount',amount,'lines',lines) order by amount desc)
    from (select category,sum(net_amount) as amount,count(*)::int as lines from general group by category) g),'[]'::jsonb),
  'general_expenses',coalesce((select jsonb_agg(jsonb_build_object('id',id,'expense_date',expense_date,'category',category,'description',description,
    'supplier_name',supplier_name,'document_type',document_type,'document_number',document_number,'net_amount',net_amount,'iva_amount',iva_amount,
    'total_amount',total_amount,'payment_method',payment_method) order by expense_date,created_at) from general),'[]'::jsonb),
  'collections',coalesce((select jsonb_agg(jsonb_build_object('id',id,'collection_date',collection_date,'project_id',project_id,'project_number',project_number,
    'project_name',project_name,'client_company',client_company,'kind',kind,'amount',amount,'payment_method',payment_method,'document_number',document_number)
    order by collection_date,created_at) from month_collections),'[]'::jsonb),
  'totals',jsonb_build_object('sales',t.sales,'project_costs',t.project_costs,'gross_margin',t.sales-t.project_costs,
   'general_expenses',t.general_expenses,'result',t.sales-t.project_costs-t.general_expenses,'wip',t.wip,
   'collections',t.collections,'payments',t.payments,'net_cash',t.collections-t.payments,
   'receivable',(select amount from receivable))
 ) into result from t;
 return result;
end $$;
revoke execute on function public.om_monthly_summary(uuid,date) from public,anon;
grant execute on function public.om_monthly_summary(uuid,date) to authenticated;

-- ---------- Cerrar y reabrir ----------
create or replace function public.om_monthly_close(target_unit uuid,target_month date,notes_text text) returns void language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); unit public.business_units; m_start date:=date_trunc('month',target_month)::date;
 today date:=(now() at time zone 'America/Santiago')::date;
begin
 if not public.has_permission('sales.closing.close') then raise exception 'Sin autorizacion'; end if;
 unit:=public.om_closing_assert_unit(target_unit);
 if m_start>=date_trunc('month',today)::date then raise exception 'El mes todavia no termina'; end if;
 -- Un mes reabierto anterior cambia lo ya reconocido: se cierra primero.
 if exists(select 1 from public.om_monthly_closings where business_unit_id=unit.id and month<m_start and status='reopened') then
  raise exception 'Primero vuelve a cerrar los meses anteriores reabiertos';
 end if;
 insert into public.om_monthly_closings(company_id,business_unit_id,month,status,snapshot,notes,closed_at,closed_by)
 values(unit.company_id,unit.id,m_start,'closed',public.om_monthly_summary(unit.id,m_start),nullif(btrim(notes_text),''),now(),me)
 on conflict(business_unit_id,month) do update set status='closed',snapshot=excluded.snapshot,notes=excluded.notes,
  closed_at=excluded.closed_at,closed_by=excluded.closed_by,reopened_at=null,reopened_by=null,reopen_reason=null
 where public.om_monthly_closings.status<>'closed';
 if not found then raise exception 'El mes ya esta cerrado'; end if;
end $$;
revoke execute on function public.om_monthly_close(uuid,date,text) from public,anon;
grant execute on function public.om_monthly_close(uuid,date,text) to authenticated;

create or replace function public.om_monthly_reopen(target_unit uuid,target_month date,reason text) returns void language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); unit public.business_units; m_start date:=date_trunc('month',target_month)::date;
begin
 if not public.has_permission('sales.closing.close') then raise exception 'Sin autorizacion'; end if;
 unit:=public.om_closing_assert_unit(target_unit);
 if nullif(btrim(reason),'') is null then raise exception 'Debes indicar el motivo de la reapertura'; end if;
 if exists(select 1 from public.om_monthly_closings where business_unit_id=unit.id and month>m_start and status='closed') then
  raise exception 'Primero reabre los meses posteriores';
 end if;
 update public.om_monthly_closings set status='reopened',reopened_at=now(),reopened_by=me,reopen_reason=btrim(reason)
 where business_unit_id=unit.id and month=m_start and status='closed';
 if not found then raise exception 'Ese mes no esta cerrado'; end if;
end $$;
revoke execute on function public.om_monthly_reopen(uuid,date,text) from public,anon;
grant execute on function public.om_monthly_reopen(uuid,date,text) to authenticated;

commit;
