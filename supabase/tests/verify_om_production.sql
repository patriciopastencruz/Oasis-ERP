\set ON_ERROR_STOP on
begin;

select id as company_id from public.companies where code='OASIS' \gset
select id as om_unit_id from public.business_units where company_id=:'company_id' and code='OM' \gset
\set boss_id '00000000-0000-4000-8000-0000000d9001'
\set operator_id '00000000-0000-4000-8000-0000000d9002'
\set foreman_id '00000000-0000-4000-8000-0000000d9003'
\set worker_id '00000000-0000-4000-8000-0000000d9004'
\set alerts_id '00000000-0000-4000-8000-0000000d9005'
\set project_id '00000000-0000-4000-8000-0000000d9101'

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at) values
 (:'boss_id','authenticated','authenticated','prod-boss@local.test','x',now(),now(),now()),
 (:'operator_id','authenticated','authenticated','prod-operator@local.test','x',now(),now(),now()),
 (:'foreman_id','authenticated','authenticated','prod-foreman@local.test','x',now(),now(),now()),
 (:'worker_id','authenticated','authenticated','prod-worker@local.test','x',now(),now(),now()),
 (:'alerts_id','authenticated','authenticated','prod-alerts@local.test','x',now(),now(),now());
insert into public.profiles(id,role_id,first_name,last_name,email,job_title,created_by) values
 (:'boss_id',(select id from public.roles where key='general_manager'),'Prod','Gerente','prod-boss@local.test','Pruebas',:'boss_id'),
 (:'operator_id',(select id from public.roles where key='production_operator'),'Prod','Soldador','prod-operator@local.test','Pruebas',:'boss_id'),
 (:'foreman_id',(select id from public.roles where key='foreman'),'Prod','Encargado','prod-foreman@local.test','Pruebas',:'boss_id'),
 (:'worker_id',(select id from public.roles where key='worker'),'Prod','Otro','prod-worker@local.test','Pruebas',:'boss_id'),
 (:'alerts_id',(select id from public.roles where key='superadmin'),'Prod','Dueño','prod-alerts@local.test','Pruebas',:'boss_id');
insert into public.user_companies(user_id,company_id) values(:'boss_id',:'company_id'),(:'operator_id',:'company_id'),(:'foreman_id',:'company_id'),(:'worker_id',:'company_id'),(:'alerts_id',:'company_id');
insert into public.user_business_units(user_id,company_id,business_unit_id) values
 (:'boss_id',:'company_id',:'om_unit_id'),(:'operator_id',:'company_id',:'om_unit_id'),(:'foreman_id',:'company_id',:'om_unit_id'),(:'worker_id',:'company_id',:'om_unit_id'),(:'alerts_id',:'company_id',:'om_unit_id');
\set quotation_id '00000000-0000-4000-8000-0000000d9201'
\set line_id '00000000-0000-4000-8000-0000000d9301'
insert into public.om_quotations(id,company_id,business_unit_id,client_company,net,iva,total,status,created_by)
values(:'quotation_id',:'company_id',:'om_unit_id','Cliente',100,19,119,'delivered',:'boss_id');
insert into public.om_quotation_lines(id,company_id,business_unit_id,quotation_id,position,description,quantity,unit_price,line_total)
values(:'line_id',:'company_id',:'om_unit_id',:'quotation_id',1,'Módulo oficina 6x3 panel isopol con baño',2,50,100);
insert into public.om_projects(id,company_id,business_unit_id,project_number,name,client_company,responsible_id,status,quotation_id,created_by)
values(:'project_id',:'company_id',:'om_unit_id','PRY-TEST-1','Proyecto producción','Cliente',:'boss_id','manufacturing',:'quotation_id',:'boss_id');

-- El catálogo del procedimiento quedó cargado.
do $$
begin
  if (select count(*) from public.om_production_route_stages rs join public.om_production_routes r on r.id=rs.route_id where r.code='A')<>7
     or (select sum(rs.standard_days) from public.om_production_route_stages rs join public.om_production_routes r on r.id=rs.route_id where r.code='A')<>10.5
     or (select sum(rs.standard_days) from public.om_production_route_stages rs join public.om_production_routes r on r.id=rs.route_id where r.code='C')<>9
     or (select count(*) from public.om_production_route_stages rs join public.om_production_routes r on r.id=rs.route_id where r.code='BANO')<>4 then
    raise exception 'Catálogo de etapas mal cargado';
  end if;
end $$;

set local role authenticated;

-- Gerencia crea dos módulos tipo B con baño: 4 + 4 etapas cada uno.
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'boss_id'),true);
do $$
declare failed boolean;
begin
  if public.om_production_create_modules('00000000-0000-4000-8000-0000000d9101',jsonb_build_object('route_code','B','has_bathroom',true,'quantity',2,
       'quotation_line_id','00000000-0000-4000-8000-0000000d9301'))<>2 then
    raise exception 'No creó los módulos';
  end if;
  if (select count(*) from public.om_production_stages s join public.om_production_modules m on m.id=s.module_id where m.project_id='00000000-0000-4000-8000-0000000d9101')<>16 then
    raise exception 'Etapas mal creadas';
  end if;
  if (select string_agg(code,',' order by module_number) from public.om_production_modules where project_id='00000000-0000-4000-8000-0000000d9101')<>'PRY-TEST-1-M1,PRY-TEST-1-M2' then
    raise exception 'Correlativo de módulos mal asignado';
  end if;
  if (select modules_created from public.om_production_project_lines('00000000-0000-4000-8000-0000000d9101'))<>2
     or (select count(*) from public.om_production_modules where label='Módulo oficina 6x3 panel isopol con baño')<>2 then
    raise exception 'Los módulos no quedaron amarrados a lo vendido';
  end if;
  failed := false;
  begin perform public.om_production_create_modules('00000000-0000-4000-8000-0000000d9101',jsonb_build_object('route_code','B','quotation_line_id',gen_random_uuid()));
  exception when others then failed := sqlerrm like 'Esa linea no pertenece%'; end;
  if not failed then raise exception 'Se aceptó una línea de otra cotización'; end if;
  failed := false;
  begin perform public.om_production_create_modules('00000000-0000-4000-8000-0000000d9101',jsonb_build_object('route_code','D','has_bathroom',true));
  exception when others then failed := sqlerrm like 'Este tipo de modulo no lleva bano%'; end;
  if not failed then raise exception 'Una bodega aceptó baño'; end if;
end $$;

create temp table t as
select m.qr_token as token,m.id as module_id,
 (select id from public.om_production_stages where module_id=m.id and position=1) as s1,
 (select id from public.om_production_stages where module_id=m.id and position=2) as s2
from public.om_production_modules m where m.project_id='00000000-0000-4000-8000-0000000d9101' and m.module_number=1;
grant select on t to authenticated;

-- Gerencia asigna al soldador; no se puede asignar a alguien sin permiso de producción ni repetir.
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'boss_id'),true);
do $$
declare failed boolean;
begin
  perform public.om_production_assign((select module_id from t),'00000000-0000-4000-8000-0000000d9002',false);
  failed := false;
  begin perform public.om_production_assign((select module_id from t),'00000000-0000-4000-8000-0000000d9002',false);
  exception when others then failed := sqlerrm like 'Ese operador ya esta asignado%'; end;
  if not failed then raise exception 'Se asignó dos veces al mismo operador'; end if;
  failed := false;
  begin perform public.om_production_assign((select module_id from t),'00000000-0000-4000-8000-0000000d9004',false);
  exception when others then failed := sqlerrm like 'Esa persona no es operador%'; end;
  if not failed then raise exception 'Se asignó a alguien sin permiso de producción'; end if;
end $$;

-- Un trabajador sin permiso de producción no ve ni marca nada.
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'worker_id'),true);
do $$
declare failed boolean;
begin
  if exists(select 1 from public.om_production_modules) then raise exception 'Un trabajador sin permiso ve los módulos'; end if;
  failed := false;
  begin perform public.om_production_act((select token from t),(select s1 from t),'start','{}');
  exception when others then failed := sqlerrm like 'Sin autorizacion%'; end;
  if not failed then raise exception 'Un trabajador sin permiso inició una etapa'; end if;
end $$;

-- El operador inicia la estructura; no puede saltarse etapas ni dar V°B°.
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'operator_id'),true);
do $$
declare failed boolean;
begin
  if (select count(*) from public.om_production_modules)<2 then raise exception 'El operador no ve los módulos'; end if;
  if not exists(select 1 from public.om_production_assignments where profile_id='00000000-0000-4000-8000-0000000d9002' and removed_at is null) then
    raise exception 'El operador no ve su asignación';
  end if;
  if not exists(select 1 from public.notifications where recipient_id='00000000-0000-4000-8000-0000000d9002' and event_key='production.module_assigned') then
    raise exception 'No se avisó al operador asignado';
  end if;
  failed := false;
  begin perform public.om_production_act((select token from t),(select s2 from t),'start','{}');
  exception when others then failed := sqlerrm like 'Esa etapa ya no es la etapa en curso%'; end;
  if not failed then raise exception 'Se inició una etapa saltándose la anterior'; end if;
  failed := false;
  begin perform public.om_production_act('ffffffffffffffffffffffffffffffff',(select s1 from t),'start','{}');
  exception when others then failed := sqlerrm like 'Modulo no encontrado%'; end;
  if not failed then raise exception 'Se aceptó un QR inexistente'; end if;

  if public.om_production_act((select token from t),(select s1 from t),'start','{}')<>'in_progress' then raise exception 'No quedó en curso'; end if;
  failed := false;
  begin perform public.om_production_act((select token from t),(select s1 from t),'join','{}');
  exception when others then failed := sqlerrm like 'Ya estas registrado%'; end;
  if not failed then raise exception 'El mismo operador se unió dos veces'; end if;

  -- Detenerse exige motivo válido y explicación.
  failed := false;
  begin perform public.om_production_act((select token from t),(select s1 from t),'stop',jsonb_build_object('reason','colacion','comment','almuerzo'));
  exception when others then failed := sqlerrm like 'Elige el motivo%'; end;
  if not failed then raise exception 'Se detuvo por un motivo no permitido'; end if;
  if public.om_production_act((select token from t),(select s1 from t),'stop',jsonb_build_object('reason','material','comment','Falta perfil 100x50'))<>'stopped' then
    raise exception 'No quedó detenida';
  end if;
  failed := false;
  begin perform public.om_production_act((select token from t),(select s1 from t),'finish','{}');
  exception when others then failed := sqlerrm like 'Solo se puede terminar una etapa en curso%'; end;
  if not failed then raise exception 'Se terminó una etapa detenida'; end if;
  perform public.om_production_act((select token from t),(select s1 from t),'resume','{}');
  if public.om_production_act((select token from t),(select s1 from t),'finish','{}')<>'waiting_approval' then raise exception 'No quedó esperando V°B°'; end if;

  failed := false;
  begin perform public.om_production_act((select token from t),(select s1 from t),'approve','{}');
  exception when others then failed := sqlerrm like 'Sin autorizacion%'; end;
  if not failed then raise exception 'Un operador dio el V°B°'; end if;
end $$;

-- El encargado observa (vuelve al operador), luego aprueba; recién ahí se habilita la etapa 2.
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'foreman_id'),true);
do $$
declare failed boolean;
begin
  failed := false;
  begin perform public.om_production_act((select token from t),(select s1 from t),'observe','{}');
  exception when others then failed := sqlerrm like 'Escribe que hay que corregir%'; end;
  if not failed then raise exception 'Se observó sin decir qué corregir'; end if;
  if public.om_production_act((select token from t),(select s1 from t),'observe',jsonb_build_object('comment','Revisar escuadra'))<>'observed' then
    raise exception 'No quedó observada';
  end if;
end $$;

select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'operator_id'),true);
select public.om_production_act((select token from t),(select s1 from t),'start','{}');
select public.om_production_act((select token from t),(select s1 from t),'finish','{}');

select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'foreman_id'),true);
do $$
declare failed boolean; e uuid; s text;
begin
  if public.om_production_act((select token from t),(select s1 from t),'approve','{}')<>'approved' then raise exception 'No quedó aprobada'; end if;

  -- Correcciones: no se puede dejar una hora fuera de orden ni en el futuro; la marca original queda anulada.
  select id into e from public.om_production_events where stage_id=(select s1 from t) and kind='finish' and voided_at is null
   order by occurred_at desc,seq desc limit 1;
  failed := false;
  begin perform public.om_production_correct_event(e,now()+interval '1 hour','Olvidó marcar');
  exception when others then failed := sqlerrm like 'La hora corregida no puede ser futura%'; end;
  if not failed then raise exception 'Se aceptó una hora futura'; end if;
  failed := false;
  begin perform public.om_production_correct_event(e,now()-interval '30 days','Olvidó marcar');
  exception when others then failed := sqlerrm like 'La hora corregida debe quedar despues%'; end;
  if not failed then raise exception 'Se aceptó una corrección antes del inicio'; end if;
end $$;

-- Trabajo adicional al final y anulación: solo gerencia anula.
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'boss_id'),true);
do $$
declare failed boolean;
begin
  -- Con el V°B° de la estructura, la etapa 2 ya se puede iniciar.
  if public.om_production_act((select token from t),(select s2 from t),'start','{}')<>'in_progress' then raise exception 'La etapa siguiente no se habilitó'; end if;
  perform public.om_production_add_extra_stage((select module_id from t),'Radier de apoyo',1.5);
  if (select max(position) from public.om_production_stages where module_id=(select module_id from t))<>9 then raise exception 'El adicional no quedó al final'; end if;
  perform public.om_production_set_holiday('2027-09-17','Fiestas Patrias (prueba)',false);
  if not exists(select 1 from public.om_production_holidays where holiday='2027-09-17') then raise exception 'No se guardó el feriado'; end if;
  perform public.om_production_cancel_module((select module_id from t),'Cliente redujo el pedido');
  failed := false;
  begin perform public.om_production_act((select token from t),(select s2 from t),'start','{}');
  exception when others then failed := sqlerrm like 'El modulo esta anulado%'; end;
  if not failed then raise exception 'Se marcó en un módulo anulado'; end if;
end $$;

select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'foreman_id'),true);
do $$
declare failed boolean;
begin
  failed := false;
  begin perform public.om_production_create_modules('00000000-0000-4000-8000-0000000d9101',jsonb_build_object('route_code','A'));
  exception when others then failed := sqlerrm like 'Sin autorizacion%'; end;
  if not failed then raise exception 'El encargado creó módulos sin permiso'; end if;
end $$;

-- Nada se borra: las marcas quedan auditadas.
reset role;
do $$
begin
  if (select count(*) from public.audit_logs where entity_type='om_production_events')<9 then raise exception 'Faltan registros de auditoría'; end if;
  -- Término y detención: correo solo a quien tiene production.email_alerts (superadmin); el encargado los ve en la campana.
  if not exists(select 1 from public.approval_email_outbox
    where recipient_email='prod-alerts@local.test' and event_key='production.stage_finished.review_assigned') then
    raise exception 'El término de etapa no se envió por correo a quien recibe alertas';
  end if;
  if not exists(select 1 from public.approval_email_outbox
    where recipient_email='prod-alerts@local.test' and event_key='production.stage_stopped.review_assigned'
      and body like '%por falta de material: Falta perfil 100x50%') then
    raise exception 'La detención no se envió por correo a quien recibe alertas';
  end if;
  if exists(select 1 from public.approval_email_outbox where recipient_email in('prod-foreman@local.test','prod-boss@local.test') and event_key like 'production.%') then
    raise exception 'Le llegó un correo de producción a alguien sin production.email_alerts';
  end if;
  if not exists(select 1 from public.notifications where recipient_id='00000000-0000-4000-8000-0000000d9003' and event_key='production.stage_stopped') then
    raise exception 'El encargado no vio la detención en la campana';
  end if;
  if exists(select 1 from public.approval_email_outbox where recipient_email='prod-operator@local.test' and event_key like 'production.%') then
    raise exception 'Al operador que detuvo le llegó su propio correo';
  end if;
end $$;

select 'verify_om_production OK' as result;
rollback;
