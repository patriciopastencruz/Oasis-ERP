begin;

-- Cambiar el medio de un pago ya registrado (por ejemplo, «transferencia» que en realidad fue con tarjeta).
-- Hasta ahora solo se podía anular el pago y registrar otro, pero anular es de administración y el comprobante
-- quedaba en el pago anulado. El cambio conserva el pago, su comprobante y su historia, y deja auditoría.
--
-- Reglas:
--  * Permiso lodging.payments.manage (recepción) y acceso al hostal.
--  * Solo pagos confirmados; el medio nuevo debe ser distinto y válido; el motivo es obligatorio.
--  * Si el cierre diario del día del pago ya se emitió (día anterior a hoy), solo quien puede anular pagos
--    (lodging.payments.void): el cierre emitido conserva su foto, el cambio queda en la auditoría.
--  * Si el cierre mensual de ese mes está cerrado, no se cambia.
create or replace function public.lodging_change_payment_method(target_payment uuid, new_method text, change_reason text)
returns void language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  p public.lodging_reservation_payments;
  d date;
  reason text := btrim(coalesce(change_reason,''));
begin
  if me is null or not public.has_permission('lodging.payments.manage') then raise exception 'Sin autorizacion'; end if;
  if new_method is null or new_method not in ('transfer','cash','card','booking','airbnb','company','other') then
    raise exception 'Medio de pago no valido';
  end if;
  if char_length(reason) < 3 or char_length(reason) > 300 then raise exception 'Indica el motivo del cambio'; end if;
  select * into p from public.lodging_reservation_payments where id = target_payment for update;
  if p.id is null or not public.can_access_unit(p.company_id, p.business_unit_id) then raise exception 'Pago no encontrado'; end if;
  if p.status <> 'confirmed' then raise exception 'Solo se cambia el medio de un pago confirmado'; end if;
  if p.payment_method = new_method then raise exception 'El pago ya tiene ese medio'; end if;
  d := (p.paid_at at time zone 'America/Santiago')::date;
  if exists (select 1 from public.lodging_monthly_closings c
             where c.business_unit_id = p.business_unit_id and c.period = date_trunc('month', d)::date and c.status = 'closed') then
    raise exception 'El cierre mensual de ese mes ya esta cerrado';
  end if;
  if d < (now() at time zone 'America/Santiago')::date
     and exists (select 1 from public.lodging_daily_closings c
                 where c.business_unit_id = p.business_unit_id and c.closing_date = d and c.status = 'issued')
     and not public.has_permission('lodging.payments.void') then
    raise exception 'El cierre de ese dia ya fue emitido: pide a administracion el cambio';
  end if;
  update public.lodging_reservation_payments
     set payment_method = new_method,
         notes = left(concat_ws(' · ', nullif(btrim(coalesce(notes,'')), ''), 'Medio cambiado de ' || p.payment_method || ' a ' || new_method || ': ' || reason), 500)
   where id = p.id;
  insert into public.audit_logs(company_id, business_unit_id, actor_id, action, entity_type, entity_id, old_data, new_data)
  values (p.company_id, p.business_unit_id, me, 'lodging_payment_method_changed', 'lodging_reservation_payments', p.id,
          jsonb_build_object('payment_method', p.payment_method),
          jsonb_build_object('payment_method', new_method, 'reason', reason, 'reservation_id', p.reservation_id,
                             'amount', p.amount, 'paid_at', p.paid_at));
end $$;
revoke execute on function public.lodging_change_payment_method(uuid, text, text) from public, anon;
grant execute on function public.lodging_change_payment_method(uuid, text, text) to authenticated;

-- Un mismo comprobante puede respaldar varios pagos (una transferencia o un voucher que cubre dos reservas).
-- Devuelve, por archivo, cuánto suman los pagos confirmados que lo usan, incluso de otras reservas del hostal,
-- para validar el monto leído por la IA contra esa suma y no contra cada pago por separado.
create or replace function public.lodging_receipt_share_totals(target_unit uuid, hashes text[])
returns table(file_sha256 text, total numeric, payments integer)
language sql stable security invoker set search_path='' as $$
  select k.k, sum(k.amount), count(*)::int
  from (select distinct on (x.pid, x.k) x.pid, x.k, x.amount
        from public.lodging_payment_keys x
        where x.kind = 'file' and x.uid = target_unit and x.k = any(hashes)
        order by x.pid, x.k) k
  group by k.k
$$;
revoke execute on function public.lodging_receipt_share_totals(uuid, text[]) from public, anon;
grant execute on function public.lodging_receipt_share_totals(uuid, text[]) to authenticated;

commit;
