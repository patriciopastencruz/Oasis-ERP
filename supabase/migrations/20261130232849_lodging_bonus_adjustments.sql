begin;

-- Correcciones del bono de un mes, visibles en el reporte para quienes lo reciben:
--  · order_met: administración da por cumplido el orden administrativo de un hostal ese mes
--    (el cierre del fin de semana depende de la recepción de turno y afecta a todas).
--  · extra_award: monto adicional a una persona (por ejemplo, premio al esfuerzo).
-- Nunca se borran: se anulan con motivo y quedan en auditoría.
create table public.lodging_bonus_adjustments(
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id),
 -- Obligatorio en order_met; el premio es de la persona, no de un hostal.
 business_unit_id uuid,
 month date not null check(month=date_trunc('month',month)::date),
 kind text not null check(kind in('order_met','extra_award')),
 person_id uuid references public.profiles(id),
 person_name text check(person_name is null or char_length(person_name)<=120),
 amount numeric(14,0) not null default 0 check(amount>=0),
 reason text not null check(char_length(btrim(reason)) between 3 and 300),
 created_by uuid references public.profiles(id),
 created_at timestamptz not null default now(),
 voided_at timestamptz,
 voided_by uuid references public.profiles(id),
 void_reason text check(void_reason is null or char_length(btrim(void_reason)) between 3 and 300),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 check((kind='order_met' and business_unit_id is not null and amount=0)
  or (kind='extra_award' and person_id is not null and amount>0)),
 check((voided_at is null)=(void_reason is null))
);
create unique index lodging_bonus_adjustments_order_uidx on public.lodging_bonus_adjustments(business_unit_id,month)
 where kind='order_met' and voided_at is null;
create index lodging_bonus_adjustments_month_idx on public.lodging_bonus_adjustments(company_id,month) where voided_at is null;
create index lodging_bonus_adjustments_unit_idx on public.lodging_bonus_adjustments(business_unit_id);
create index lodging_bonus_adjustments_person_idx on public.lodging_bonus_adjustments(person_id);
create index lodging_bonus_adjustments_created_by_idx on public.lodging_bonus_adjustments(created_by);
create index lodging_bonus_adjustments_voided_by_idx on public.lodging_bonus_adjustments(voided_by);

create trigger audit_lodging_bonus_adjustments after insert or update on public.lodging_bonus_adjustments for each row execute function public.audit_row_change();

alter table public.lodging_bonus_adjustments enable row level security;
create policy lodging_bonus_adjustments_read on public.lodging_bonus_adjustments for select to authenticated
 using(public.can_access_company(company_id) and public.has_permission('kpis.view')
  and (business_unit_id is null or public.can_access_unit(company_id,business_unit_id)));
revoke all on public.lodging_bonus_adjustments from public,anon,authenticated;
grant select on public.lodging_bonus_adjustments to authenticated;
grant select,insert,update on public.lodging_bonus_adjustments to service_role;

-- payload: kind, unit_id (order_met), person_id (extra_award), amount (extra_award), reason.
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
 if k='order_met' then
  select * into unit from public.business_units where id=(payload->>'unit_id')::uuid and deleted_at is null;
  if unit.id is null or unit.code not in('HU','HOC','HOB') or not public.can_access_unit(unit.company_id,unit.id) then raise exception 'Unidad no autorizada'; end if;
  insert into public.lodging_bonus_adjustments(company_id,business_unit_id,month,kind,reason,created_by)
  values(unit.company_id,unit.id,target_month,'order_met',v_reason,auth.uid()) returning id into new_id;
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

create or replace function public.lodging_void_bonus_adjustment(target uuid,void_text text) returns void language plpgsql security definer set search_path='' as $$
declare adj public.lodging_bonus_adjustments;
begin
 if not public.has_permission('kpis.bonus.manage') then raise exception 'Sin autorizacion'; end if;
 select * into adj from public.lodging_bonus_adjustments where id=target and voided_at is null;
 if adj.id is null or not public.can_access_company(adj.company_id)
  or (adj.business_unit_id is not null and not public.can_access_unit(adj.company_id,adj.business_unit_id)) then raise exception 'Correccion no encontrada'; end if;
 if char_length(btrim(coalesce(void_text,''))) not between 3 and 300 then raise exception 'El motivo debe tener entre 3 y 300 caracteres'; end if;
 update public.lodging_bonus_adjustments set voided_at=now(),voided_by=auth.uid(),void_reason=btrim(void_text) where id=adj.id;
end $$;
revoke execute on function public.lodging_void_bonus_adjustment(uuid,text) from public,anon;
grant execute on function public.lodging_void_bonus_adjustment(uuid,text) to authenticated;

commit;
