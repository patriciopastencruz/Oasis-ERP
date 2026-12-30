begin;

-- Conector de Claude (servidor MCP en /api/mcp/lucia). Claude lee los chats de
-- Lucía con la cuenta de la persona conectada y solo puede dejar propuestas:
-- el envío lo aprueba esa misma persona dentro del ERP.

-- Quién puede usar el conector. Sin GRANT de escritura: se cambia por SQL.
create table public.lucia_connector_access (
  company_id uuid primary key references public.companies(id),
  business_unit_id uuid not null references public.business_units(id),
  user_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create index lucia_connector_access_user_idx on public.lucia_connector_access(user_id);
alter table public.lucia_connector_access enable row level security;
revoke all on public.lucia_connector_access from anon, authenticated;
grant select on public.lucia_connector_access to authenticated;
grant select, insert, update, delete on public.lucia_connector_access to service_role;
create policy lucia_connector_access_read on public.lucia_connector_access
  for select to authenticated using (user_id = auth.uid());

create table public.lucia_connector_replies (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  business_unit_id uuid not null references public.business_units(id),
  conversation_id uuid not null references public.lucia_conversations(id),
  content text not null check (length(content) between 1 and 4000),
  status text not null default 'pending' check (status in ('pending', 'sent', 'discarded', 'superseded')),
  edited boolean not null default false,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  sent_message_id uuid references public.lucia_messages(id)
);
create index lucia_connector_replies_user_idx on public.lucia_connector_replies(created_by, status, created_at desc);
create unique index lucia_connector_replies_one_pending on public.lucia_connector_replies(conversation_id, created_by) where status = 'pending';
alter table public.lucia_connector_replies enable row level security;
revoke all on public.lucia_connector_replies from anon, authenticated;
grant select on public.lucia_connector_replies to authenticated;
grant select, insert, update, delete on public.lucia_connector_replies to service_role;
create policy lucia_connector_replies_read on public.lucia_connector_replies
  for select to authenticated using (created_by = auth.uid());

-- Las sesiones OAuth (Claude y otras aplicaciones conectadas) llevan client_id
-- en el token; la sesión normal del ERP no.
create function public.lucia_is_oauth_session() returns boolean
language sql stable set search_path = '' as $$
  select nullif(auth.jwt() ->> 'client_id', '') is not null
$$;

create function public.lucia_connector_enabled() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.has_permission('lucia.inbox.view') and public.has_permission('lucia.inbox.reply')
    and exists (select 1 from public.lucia_connector_access a where a.user_id = auth.uid())
$$;

create function public.lucia_connector_propose(target_conversation uuid, body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare c public.lucia_conversations; rid uuid; txt text := trim(coalesce(body, ''));
begin
  if not public.lucia_connector_enabled() then raise exception 'Tu cuenta no tiene habilitado el conector de Lucía'; end if;
  select * into c from public.lucia_conversations where id = target_conversation for update;
  if not found or not public.lucia_can_access_conversation(c)
     or not exists (select 1 from public.lucia_connector_access a where a.user_id = auth.uid() and a.company_id = c.company_id)
  then raise exception 'Conversación no autorizada'; end if;
  if c.channel <> 'whatsapp' then raise exception 'Este chat no es de WhatsApp'; end if;
  if c.status = 'closed' then raise exception 'La conversación está cerrada'; end if;
  if txt = '' then raise exception 'El mensaje no puede estar vacío'; end if;
  if length(txt) > 4000 then raise exception 'El mensaje es demasiado largo'; end if;
  update public.lucia_connector_replies set status = 'superseded', decided_at = now()
    where conversation_id = c.id and created_by = auth.uid() and status = 'pending';
  insert into public.lucia_connector_replies(company_id, business_unit_id, conversation_id, content, created_by)
    values (c.company_id, c.business_unit_id, c.id, txt, auth.uid()) returning id into rid;
  return rid;
end $$;

create function public.lucia_connector_send(target_reply uuid, final_content text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare r public.lucia_connector_replies; mid uuid; txt text := trim(coalesce(final_content, ''));
begin
  if public.lucia_is_oauth_session() then raise exception 'El envío se aprueba dentro del ERP'; end if;
  if not public.lucia_connector_enabled() then raise exception 'Sin autorización'; end if;
  select * into r from public.lucia_connector_replies where id = target_reply and created_by = auth.uid() for update;
  if not found then raise exception 'Respuesta no encontrada'; end if;
  if r.status <> 'pending' then raise exception 'Esta respuesta ya fue enviada, descartada o reemplazada'; end if;
  if txt = '' then raise exception 'El mensaje no puede estar vacío'; end if;
  mid := public.lucia_send_reply(r.conversation_id, txt);
  update public.lucia_connector_replies
    set status = 'sent', content = txt, edited = txt <> r.content, decided_at = now(), sent_message_id = mid
    where id = r.id;
  return mid;
end $$;

create function public.lucia_connector_discard(target_reply uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.lucia_is_oauth_session() then raise exception 'Esto se decide dentro del ERP'; end if;
  update public.lucia_connector_replies set status = 'discarded', decided_at = now()
    where id = target_reply and created_by = auth.uid() and status = 'pending';
  if not found then raise exception 'Esta respuesta ya no está pendiente'; end if;
end $$;

revoke all on function public.lucia_is_oauth_session(), public.lucia_connector_enabled(),
  public.lucia_connector_propose(uuid, text), public.lucia_connector_send(uuid, text),
  public.lucia_connector_discard(uuid) from public, anon;
grant execute on function public.lucia_is_oauth_session(), public.lucia_connector_enabled(),
  public.lucia_connector_propose(uuid, text), public.lucia_connector_send(uuid, text),
  public.lucia_connector_discard(uuid) to authenticated, service_role;

-- Todo envío o decisión del ERP sobre un chat pasa por esta función: una sesión
-- OAuth no puede responder, aunque la persona conectada tenga el permiso.
do $patch$
declare src text; anchor text := 'if not public.has_permission(''lucia.inbox.reply'') then raise exception ''Sin autorización''; end if;';
begin
  src := pg_get_functiondef('public.lucia_conversation_for_reply(uuid)'::regprocedure);
  if position(anchor in src) = 0 then raise exception 'lucia_conversation_for_reply cambió: revisar el parche'; end if;
  execute replace(src, anchor, anchor || E'\n if public.lucia_is_oauth_session() then raise exception ''Desde una aplicación conectada no se puede responder: el envío se aprueba dentro del ERP''; end if;');
end $patch$;

commit;
