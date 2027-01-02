begin;

-- Correcciones del bono: administración también puede dar por cumplido el puntaje de Booking de un hostal
-- en un mes (booking_met). Igual que las demás, se ve como «Corregido», queda con motivo y se anula, no se borra.
alter table public.lodging_bonus_adjustments
 drop constraint lodging_bonus_adjustments_kind_chk,
 drop constraint lodging_bonus_adjustments_shape_chk;
alter table public.lodging_bonus_adjustments
 add constraint lodging_bonus_adjustments_kind_chk check(kind in('order_met','improvements_met','booking_met','extra_award')),
 add constraint lodging_bonus_adjustments_shape_chk check(
  (kind in('order_met','improvements_met','booking_met') and business_unit_id is not null and amount=0)
  or (kind='extra_award' and person_id is not null and amount>0));
drop index public.lodging_bonus_adjustments_unit_kind_uidx;
create unique index lodging_bonus_adjustments_unit_kind_uidx on public.lodging_bonus_adjustments(business_unit_id,month,kind)
 where kind in('order_met','improvements_met','booking_met') and voided_at is null;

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
 if k in('order_met','improvements_met','booking_met') then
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
