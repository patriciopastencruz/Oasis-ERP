-- Conector de Claude: propone, no envía. Requiere la migración aplicada, la
-- configuración de Lucía y un usuario activo con lucia.inbox.reply. No deja datos.
begin;
do $$
declare
  s public.lucia_settings; uid uuid; other uuid; conv uuid; r1 uuid; r2 uuid; mid uuid; n int;
  erp text; claude text;
begin
  select * into strict s from public.lucia_settings limit 1;
  select p.id into strict uid from public.profiles p
    join public.role_permissions rp on rp.role_id = p.role_id
    join public.permissions pm on pm.id = rp.permission_id and pm.key = 'lucia.inbox.reply'
    where p.active and p.deleted_at is null limit 1;
  select id into other from public.profiles where id <> uid limit 1;
  insert into public.user_business_units(user_id, company_id, business_unit_id) values (uid, s.company_id, s.business_unit_id) on conflict do nothing;
  insert into public.lucia_conversations(company_id, business_unit_id, hostel_assigned, channel, contact_jid, contact_name)
    values (s.company_id, s.business_unit_id, true, 'whatsapp', 'prueba-conector@test', 'Prueba') returning id into conv;
  erp := json_build_object('sub', uid, 'role', 'authenticated')::text;
  claude := json_build_object('sub', uid, 'role', 'authenticated', 'client_id', 'claude-test')::text;

  -- Sin estar en la lista de acceso no se puede proponer.
  delete from public.lucia_connector_access;
  perform set_config('request.jwt.claims', claude, true);
  begin perform public.lucia_connector_propose(conv, 'hola'); raise exception 'FALLA: propuso sin acceso';
  exception when others then if sqlerrm not like '%no tiene habilitado%' then raise; end if; end;

  insert into public.lucia_connector_access(company_id, business_unit_id, user_id) values (s.company_id, s.business_unit_id, uid);
  r1 := public.lucia_connector_propose(conv, 'primera');
  r2 := public.lucia_connector_propose(conv, 'segunda');
  if (select status from public.lucia_connector_replies where id = r1) <> 'superseded' then raise exception 'FALLA: no reemplazó la anterior'; end if;
  select count(*) into n from public.lucia_messages where conversation_id = conv;
  if n <> 0 then raise exception 'FALLA: proponer envió un mensaje'; end if;

  -- Con la sesión de Claude no se envía ni se aprueba por ningún camino.
  begin perform public.lucia_connector_send(r2, 'x'); raise exception 'FALLA: Claude aprobó';
  exception when others then if sqlerrm not like '%dentro del ERP%' then raise; end if; end;
  begin perform public.lucia_send_reply(conv, 'x'); raise exception 'FALLA: Claude envió';
  exception when others then if sqlerrm not like '%dentro del ERP%' then raise; end if; end;
  begin perform public.lucia_connector_discard(r2); raise exception 'FALLA: Claude descartó';
  exception when others then if sqlerrm not like '%dentro del ERP%' then raise; end if; end;

  -- Otra persona no puede aprobar la propuesta.
  perform set_config('request.jwt.claims', json_build_object('sub', other, 'role', 'authenticated')::text, true);
  begin perform public.lucia_connector_send(r2, 'x'); raise exception 'FALLA: aprobó otra persona';
  exception when others then if sqlerrm like 'FALLA%' then raise; end if; end;

  -- Quien la pidió la aprueba en el ERP: queda en cola una sola vez.
  perform set_config('request.jwt.claims', erp, true);
  mid := public.lucia_connector_send(r2, 'segunda corregida');
  if not exists (select 1 from public.lucia_messages where id = mid and content = 'segunda corregida' and delivery_status = 'queued' and sender_type = 'human')
    then raise exception 'FALLA: no quedó en cola'; end if;
  if not (select edited and status = 'sent' and sent_message_id = mid from public.lucia_connector_replies where id = r2) then raise exception 'FALLA: estado'; end if;
  begin perform public.lucia_connector_send(r2, 'x'); raise exception 'FALLA: envío doble';
  exception when others then if sqlerrm not like '%ya fue enviada%' then raise; end if; end;
  -- Responder a mano en el ERP sigue funcionando.
  perform public.lucia_send_reply(conv, 'respuesta normal');
  raise notice 'OK conector de Lucía';
end $$;
rollback;
