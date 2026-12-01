begin;

-- Metas y reglas del bono con vigencia por mes: cada fila rige desde `effective_from` hasta que
-- exista otra más nueva. Así diciembre cambia las metas sin alterar el cálculo de noviembre.
create table public.lodging_bonus_period_config(
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id),
 business_unit_id uuid not null,
 effective_from date not null check(effective_from=date_trunc('month',effective_from)::date),
 -- Los 6 indicadores base; las mejoras (opcional) tienen su propio peso y el total debe ser 100.
 weights jsonb not null,
 improvements_weight integer not null default 0 check(improvements_weight between 0 and 100),
 occupancy_goal numeric(5,2) check(occupancy_goal is null or occupancy_goal between 0 and 100),
 adr_goal numeric(14,0) check(adr_goal is null or adr_goal>=0),
 booking_goal numeric(3,1) check(booking_goal is null or booking_goal between 0 and 10),
 survey_goal numeric(3,2) not null check(survey_goal between 1 and 5),
 survey_min_responses integer not null check(survey_min_responses>=0),
 inspection_max_wait_minutes integer not null check(inspection_max_wait_minutes between 1 and 1440),
 -- Hora (Santiago) del día siguiente hasta la que un cierre diario se considera a tiempo.
 closing_deadline_hour integer not null default 6 check(closing_deadline_hour between 0 and 23),
 created_by uuid references public.profiles(id),
 created_at timestamptz not null default now(),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 unique(business_unit_id,effective_from)
);
create index lodging_bonus_period_config_company_idx on public.lodging_bonus_period_config(company_id);
create index lodging_bonus_period_config_created_by_idx on public.lodging_bonus_period_config(created_by);
create trigger audit_lodging_bonus_period_config after insert or update on public.lodging_bonus_period_config for each row execute function public.audit_row_change();

alter table public.lodging_bonus_period_config enable row level security;
create policy lodging_bonus_period_config_read on public.lodging_bonus_period_config for select to authenticated
 using(public.can_access_unit(company_id,business_unit_id) and public.has_permission('kpis.view'));
revoke all on public.lodging_bonus_period_config from public,anon,authenticated;
grant select on public.lodging_bonus_period_config to authenticated;
grant select,insert,update on public.lodging_bonus_period_config to service_role;

-- Diciembre de 2026: pesos 15/25/25/5/5/15 + 10 de mejoras (opcional); cierres hasta las 10:00 del día siguiente.
insert into public.lodging_bonus_period_config(company_id,business_unit_id,effective_from,weights,improvements_weight,occupancy_goal,adr_goal,booking_goal,survey_goal,survey_min_responses,inspection_max_wait_minutes,closing_deadline_hour)
select u.company_id,u.id,date '2026-12-01',
 '{"occupancy":15,"adr":25,"booking":25,"survey":5,"inspections":5,"order":15}'::jsonb,10,
 95,
 case u.code when 'HU' then 27000 when 'HOC' then 30000 else 31000 end,
 case u.code when 'HU' then 8.0 else 7.5 end,
 4,coalesce(c.survey_min_responses,5),70,10
from public.business_units u left join public.lodging_bonus_config c on c.business_unit_id=u.id
where u.code in('HU','HOC','HOB') and u.deleted_at is null;

-- Correcciones: ahora también la aprobación de las mejoras (opcional) de un hostal en un mes.
do $$
declare c record;
begin
 for c in select conname from pg_constraint where conrelid='public.lodging_bonus_adjustments'::regclass and contype='c'
   and (pg_get_constraintdef(oid) like '%order_met%') loop
  execute format('alter table public.lodging_bonus_adjustments drop constraint %I',c.conname);
 end loop;
end $$;
alter table public.lodging_bonus_adjustments
 add constraint lodging_bonus_adjustments_kind_chk check(kind in('order_met','improvements_met','extra_award')),
 add constraint lodging_bonus_adjustments_shape_chk check(
  (kind in('order_met','improvements_met') and business_unit_id is not null and amount=0)
  or (kind='extra_award' and person_id is not null and amount>0));
drop index public.lodging_bonus_adjustments_order_uidx;
create unique index lodging_bonus_adjustments_unit_kind_uidx on public.lodging_bonus_adjustments(business_unit_id,month,kind)
 where kind in('order_met','improvements_met') and voided_at is null;

create or replace function public.lodging_record_bonus_adjustment(target_month date,payload jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare
 unit public.business_units;
 prof public.profiles;
 k text:=payload->>'kind';
 v_reason text:=btrim(coalesce(payload->>'reason',''));
 v_amount numeric:=coalesce((payload->>'amount')::numeric,0);
 new_id uuid;
begin
 if not public.has_permission('kpis.bonus.manage') then raise exception 'Sin autorizacion'; end if;
 if target_month is null or target_month<>date_trunc('month',target_month)::date then raise exception 'El mes debe ser el primer dia'; end if;
 if char_length(v_reason) not between 3 and 300 then raise exception 'El motivo debe tener entre 3 y 300 caracteres'; end if;
 if k in('order_met','improvements_met') then
  select * into unit from public.business_units where id=(payload->>'unit_id')::uuid and deleted_at is null;
  if unit.id is null or unit.code not in('HU','HOC','HOB') or not public.can_access_unit(unit.company_id,unit.id) then raise exception 'Unidad no autorizada'; end if;
  insert into public.lodging_bonus_adjustments(company_id,business_unit_id,month,kind,reason,created_by)
  values(unit.company_id,unit.id,target_month,k,v_reason,auth.uid()) returning id into new_id;
 elsif k='extra_award' then
  if v_amount<=0 or v_amount>5000000 or v_amount<>trunc(v_amount) then raise exception 'El monto debe ser un entero entre 1 y 5.000.000'; end if;
  select * into prof from public.profiles where id=(payload->>'person_id')::uuid and active and deleted_at is null;
  if prof.id is null then raise exception 'Persona no valida'; end if;
  select * into unit from public.business_units u where u.code in('HU','HOC','HOB') and u.deleted_at is null and public.can_access_unit(u.company_id,u.id) order by u.code limit 1;
  if unit.id is null then raise exception 'Unidad no autorizada'; end if;
  insert into public.lodging_bonus_adjustments(company_id,month,kind,person_id,person_name,amount,reason,created_by)
  values(unit.company_id,target_month,'extra_award',prof.id,trim(prof.first_name||' '||prof.last_name),v_amount,v_reason,auth.uid()) returning id into new_id;
 else
  raise exception 'Tipo de correccion no valido';
 end if;
 return new_id;
end $$;
revoke execute on function public.lodging_record_bonus_adjustment(date,jsonb) from public,anon;
grant execute on function public.lodging_record_bonus_adjustment(date,jsonb) to authenticated;

commit;
