begin;

-- Los correos de Producción (etapa terminada o detenida) llegan solo a quien tenga «production.email_alerts».
-- El resto de quienes dan el V°B° sigue viendo el aviso en la campana, sin correo.

insert into public.permissions(key,module,description) values
 ('production.email_alerts','production','Recibir por correo los avisos de etapas terminadas o detenidas')
on conflict(key) do update set description=excluded.description,active=true;

-- Hoy los Superadministradores (gerente de operaciones y dueño). Se cambia desde Administración → Roles.
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key='superadmin' and p.key='production.email_alerts'
on conflict do nothing;

-- Aviso a quienes dan el V°B° (campana) y a quienes reciben correos de producción.
-- La clave termina en .review_assigned solo para estos últimos: eso es lo que la cola approval_email_outbox envía.
create function public.om_production_notify(p_unit public.business_units,p_actor uuid,p_event text,p_title text,p_body text,p_module uuid)
returns void language sql security definer set search_path='' as $$
 insert into public.notifications(company_id,business_unit_id,recipient_id,event_key,title,body,entity_type,entity_id,created_by)
 select p_unit.company_id,p_unit.id,p.id,
  p_event||case when exists(select 1 from public.role_permissions rp join public.permissions k on k.id=rp.permission_id
    where rp.role_id=p.role_id and k.key='production.email_alerts' and k.active) then '.review_assigned' else '' end,
  p_title,p_body,'om_production_module',p_module,p_actor
 from public.profiles p join public.user_business_units ubu on ubu.user_id=p.id and ubu.business_unit_id=p_unit.id
 where p.active and p.deleted_at is null and p.id is distinct from p_actor and exists(
  select 1 from public.role_permissions rp join public.permissions k on k.id=rp.permission_id
  where rp.role_id=p.role_id and k.key in('production.approve','production.email_alerts') and k.active)
$$;
revoke execute on function public.om_production_notify(public.business_units,uuid,text,text,text,uuid) from public,anon,authenticated;

create or replace function public.om_production_act(p_token text,p_stage uuid,p_action text,p_payload jsonb) returns text
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); u public.business_units; m public.om_production_modules; st public.om_production_stages;
 v_status text; v_current uuid; me_name text; v_new text;
 v_reason text:=nullif(btrim(coalesce(p_payload->>'reason','')),'');
 v_comment text:=left(nullif(btrim(coalesce(p_payload->>'comment','')),''),500);
begin
 if me is null then raise exception 'Sin autorizacion'; end if;
 if p_action in('start','join','stop','resume','finish') and not public.has_permission('production.work') then raise exception 'Sin autorizacion'; end if;
 if p_action in('approve','observe') and not public.has_permission('production.approve') then raise exception 'Sin autorizacion'; end if;
 if p_action not in('start','join','stop','resume','finish','approve','observe') then raise exception 'Accion no valida'; end if;
 u:=public.om_supply_unit();
 select * into m from public.om_production_modules where qr_token=p_token and business_unit_id=u.id for update;
 if m.id is null then raise exception 'Modulo no encontrado'; end if;
 if m.status<>'active' then raise exception 'El modulo esta anulado'; end if;
 select * into st from public.om_production_stages where id=p_stage and module_id=m.id;
 if st.id is null then raise exception 'Etapa no encontrada'; end if;
 v_current:=public.om_production_current_stage(m.id);
 if v_current is distinct from st.id then raise exception 'Esa etapa ya no es la etapa en curso del modulo. Vuelve a escanear el QR'; end if;
 v_status:=public.om_production_stage_status(st.id);

 if p_action='start' and v_status not in('pending','observed') then raise exception 'La etapa ya fue iniciada';
 elsif p_action='join' and v_status<>'in_progress' then raise exception 'Solo puedes unirte a una etapa en curso';
 elsif p_action='stop' and v_status<>'in_progress' then raise exception 'Solo se puede detener una etapa en curso';
 elsif p_action='resume' and v_status<>'stopped' then raise exception 'La etapa no esta detenida';
 elsif p_action='finish' and v_status<>'in_progress' then raise exception 'Solo se puede terminar una etapa en curso';
 elsif p_action in('approve','observe') and v_status<>'waiting_approval' then raise exception 'La etapa no esta esperando V°B°';
 end if;
 if p_action='stop' then
  if v_reason is null or v_reason not in('material','clima','ausencia') then raise exception 'Elige el motivo de la detencion'; end if;
  if v_comment is null or char_length(v_comment)<3 then raise exception 'Explica la detencion (por ejemplo, que material falta)'; end if;
 else
  v_reason:=null;
 end if;
 if p_action='observe' and (v_comment is null or char_length(v_comment)<3) then raise exception 'Escribe que hay que corregir'; end if;
 if p_action='join' and exists(
   select 1 from public.om_production_events e where e.stage_id=st.id and e.voided_at is null and e.actor_id=me and e.kind in('start','join','resume')
    and e.occurred_at>=(select max(s.occurred_at) from public.om_production_events s where s.stage_id=st.id and s.voided_at is null and s.kind='start')) then
  raise exception 'Ya estas registrado en esta etapa';
 end if;

 select btrim(coalesce(first_name,'')||' '||coalesce(last_name,'')) into me_name from public.profiles where id=me;
 insert into public.om_production_events(company_id,business_unit_id,module_id,stage_id,kind,actor_id,actor_name,reason,comment)
 values(u.company_id,u.id,m.id,st.id,p_action,me,nullif(me_name,''),v_reason,v_comment);

 if p_action='finish' then
  perform public.om_production_notify(u,me,'production.stage_finished','Etapa terminada, falta V°B°: '||m.code,
   coalesce(nullif(me_name,''),'Un operador')||' terminó «'||st.name||'» del módulo '||m.code||' ('||m.project_name||'). Revísala y da el V°B°.',
   m.id);
 elsif p_action='stop' then
  perform public.om_production_notify(u,me,'production.stage_stopped','Etapa detenida: '||m.code,
   coalesce(nullif(me_name,''),'Un operador')||' detuvo «'||st.name||'» del módulo '||m.code||' ('||m.project_name||') por '
    ||case v_reason when 'material' then 'falta de material' when 'clima' then 'clima' else 'ausencia de personal' end||': '||left(v_comment,140),
   m.id);
 end if;
 v_new:=public.om_production_stage_status(st.id);
 return v_new;
end $$;

commit;
