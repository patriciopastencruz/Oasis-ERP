begin;

-- Control de producción de Oasis Modulares (Fase 1).
--  * Cada módulo físico de un proyecto tiene un QR (token opaco) pegado en la estructura.
--  * El operador escanea y marca Iniciar / Terminar su etapa; el encargado de obra da el V°B°
--    (Aprobar u Observar) y recién ahí se habilita la etapa siguiente (procedimiento de fabricación).
--  * Solo se registra la hora del servidor. Las horas efectivas (jornada lun-vie 9:00-19:00, colación 1,5 h,
--    sin feriados) se derivan de estos registros en la aplicación; no se guardan totales.
--  * Detenciones solo justificadas: falta de material, clima o ausencia de personal.
-- Tipos de módulo y tiempos estándar según «Procedimiento y Tiempos de Fabricación de Módulos».
-- Todo se escribe con funciones de PostgreSQL; las tablas son de solo lectura con RLS. Auditoría en audit_logs.

insert into public.permissions(key,module,description) values
 ('production.view','production','Ver el avance y los tiempos de producción de los módulos'),
 ('production.work','production','Escanear el QR de un módulo e iniciar, detener o terminar su etapa (operadores)'),
 ('production.approve','production','Dar el V°B° de las etapas terminadas y corregir horas mal marcadas (encargado de obra)'),
 ('production.manage','production','Crear módulos e imprimir sus QR, agregar etapas adicionales, anular módulos y administrar feriados')
on conflict(key) do update set description=excluded.description,active=true;

insert into public.roles(key,name,description,is_system) values
 ('production_operator','Operador de producción','Escanea el QR del módulo y marca el inicio y término de su etapa',true)
on conflict(key) do update set name=excluded.name,description=excluded.description,active=true;

insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where (r.key='production_operator' and p.key='production.work')
   or (r.key='foreman' and p.key in('production.view','production.work','production.approve'))
   or (r.key in('administrator','superadmin','general_manager','operations_manager')
       and p.key in('production.view','production.work','production.approve','production.manage'))
on conflict do nothing;

-- ---------- Catálogo: tipos de módulo (rutas) y sus etapas estándar ----------
create table public.om_production_routes(
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id),
 business_unit_id uuid not null,
 code text not null check(code ~ '^[A-Z0-9_]{1,12}$'),
 name text not null check(char_length(btrim(name)) between 2 and 120),
 kind text not null check(kind in('module','addon')),
 allows_bathroom boolean not null default true,
 sort_order int not null default 0,
 active boolean not null default true,
 created_at timestamptz not null default now(),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 unique(business_unit_id,code)
);
create index om_production_routes_unit_idx on public.om_production_routes(company_id,business_unit_id,active,sort_order);

create table public.om_production_route_stages(
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id),
 business_unit_id uuid not null,
 route_id uuid not null references public.om_production_routes(id),
 position int not null check(position between 1 and 50),
 name text not null check(char_length(btrim(name)) between 2 and 160),
 standard_days numeric(5,2) not null check(standard_days>0 and standard_days<=60),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 unique(route_id,position)
);

-- Feriados que no cuentan como horas de trabajo (además de sábados y domingos).
create table public.om_production_holidays(
 company_id uuid not null references public.companies(id),
 business_unit_id uuid not null,
 holiday date not null,
 name text not null check(char_length(btrim(name)) between 2 and 120),
 created_at timestamptz not null default now(),
 primary key(business_unit_id,holiday),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id)
);
create index om_production_holidays_company_idx on public.om_production_holidays(company_id,business_unit_id,holiday);

-- ---------- Módulos, etapas y registros ----------
create table public.om_production_modules(
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id),
 business_unit_id uuid not null,
 project_id uuid not null references public.om_projects(id),
 -- Fotografía del proyecto: los operadores no pueden leer om_projects.
 project_number text,
 project_name text not null,
 module_number int not null check(module_number between 1 and 999),
 code text not null,
 label text check(label is null or char_length(label)<=80),
 -- Lo vendido que se está fabricando (línea de la cotización del proyecto) y su descripción al crear el módulo.
 quotation_line_id uuid references public.om_quotation_lines(id) on delete set null,
 sold_description text check(sold_description is null or char_length(sold_description)<=500),
 route_id uuid not null references public.om_production_routes(id),
 route_name text not null,
 has_bathroom boolean not null default false,
 qr_token text not null default encode(extensions.gen_random_bytes(16),'hex') check(qr_token ~ '^[a-f0-9]{32}$'),
 status text not null default 'active' check(status in('active','cancelled')),
 cancelled_at timestamptz,
 cancelled_by uuid references public.profiles(id),
 cancel_reason text check(cancel_reason is null or char_length(cancel_reason)<=500),
 created_by uuid not null references public.profiles(id),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 unique(project_id,module_number),
 check(status<>'cancelled' or cancel_reason is not null)
);
create unique index om_production_modules_token_idx on public.om_production_modules(qr_token);
create index om_production_modules_unit_idx on public.om_production_modules(company_id,business_unit_id,status,created_at desc);
create index om_production_modules_project_idx on public.om_production_modules(project_id);
create index om_production_modules_route_idx on public.om_production_modules(route_id);
create index om_production_modules_line_idx on public.om_production_modules(quotation_line_id) where quotation_line_id is not null;

create table public.om_production_stages(
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id),
 business_unit_id uuid not null,
 module_id uuid not null references public.om_production_modules(id),
 position int not null check(position between 1 and 80),
 name text not null check(char_length(btrim(name)) between 2 and 160),
 standard_days numeric(5,2) not null check(standard_days>0 and standard_days<=60),
 source text not null check(source in('route','bathroom','extra')),
 created_by uuid not null references public.profiles(id),
 created_at timestamptz not null default now(),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 unique(module_id,position)
);
create index om_production_stages_unit_idx on public.om_production_stages(company_id,business_unit_id);

-- Cada marca del operador o del encargado. Nunca se borra: una corrección anula la marca y crea otra.
create table public.om_production_events(
 id uuid primary key default gen_random_uuid(),
 seq bigint generated always as identity,
 company_id uuid not null references public.companies(id),
 business_unit_id uuid not null,
 module_id uuid not null references public.om_production_modules(id),
 stage_id uuid not null references public.om_production_stages(id),
 kind text not null check(kind in('start','join','stop','resume','finish','approve','observe')),
 occurred_at timestamptz not null default now(),
 actor_id uuid not null references public.profiles(id),
 actor_name text,
 reason text check(reason is null or reason in('material','clima','ausencia')),
 comment text check(comment is null or char_length(comment)<=500),
 corrects_event_id uuid references public.om_production_events(id),
 voided_at timestamptz,
 voided_by uuid references public.profiles(id),
 void_reason text check(void_reason is null or char_length(void_reason)<=500),
 created_at timestamptz not null default now(),
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id),
 check(kind<>'stop' or reason is not null),
 check(voided_at is null or void_reason is not null)
);
create index om_production_events_stage_idx on public.om_production_events(stage_id,occurred_at,seq) where voided_at is null;
create index om_production_events_module_idx on public.om_production_events(module_id,occurred_at);
create index om_production_events_unit_idx on public.om_production_events(company_id,business_unit_id,occurred_at desc);
create index om_production_events_actor_idx on public.om_production_events(actor_id,occurred_at desc);

-- Operadores asignados a un módulo por el administrador o el encargado. Quitar una asignación la cierra (removed_at).
create table public.om_production_assignments(
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id),
 business_unit_id uuid not null,
 module_id uuid not null references public.om_production_modules(id),
 profile_id uuid not null references public.profiles(id),
 operator_name text,
 assigned_by uuid not null references public.profiles(id),
 assigned_at timestamptz not null default now(),
 removed_by uuid references public.profiles(id),
 removed_at timestamptz,
 foreign key(company_id,business_unit_id) references public.business_units(company_id,id)
);
create unique index om_production_assignments_active_idx on public.om_production_assignments(module_id,profile_id) where removed_at is null;
create index om_production_assignments_profile_idx on public.om_production_assignments(profile_id) where removed_at is null;
create index om_production_assignments_unit_idx on public.om_production_assignments(company_id,business_unit_id);

create trigger om_production_modules_updated_at before update on public.om_production_modules for each row execute function public.set_updated_at();
create trigger audit_om_production_routes after insert or update on public.om_production_routes for each row execute function public.audit_row_change();
create trigger audit_om_production_route_stages after insert or update on public.om_production_route_stages for each row execute function public.audit_row_change();
create trigger audit_om_production_holidays after insert or update or delete on public.om_production_holidays for each row execute function public.audit_row_change();
create trigger audit_om_production_modules after insert or update on public.om_production_modules for each row execute function public.audit_row_change();
create trigger audit_om_production_stages after insert or update on public.om_production_stages for each row execute function public.audit_row_change();
create trigger audit_om_production_events after insert or update on public.om_production_events for each row execute function public.audit_row_change();
create trigger audit_om_production_assignments after insert or update on public.om_production_assignments for each row execute function public.audit_row_change();

-- ---------- RLS: solo lectura para quien participa de producción en la unidad ----------
alter table public.om_production_routes enable row level security;
alter table public.om_production_route_stages enable row level security;
alter table public.om_production_holidays enable row level security;
alter table public.om_production_modules enable row level security;
alter table public.om_production_stages enable row level security;
alter table public.om_production_events enable row level security;
alter table public.om_production_assignments enable row level security;

create function public.om_production_can_read() returns boolean
language sql stable security definer set search_path='' as $$
 select public.has_permission('production.view') or public.has_permission('production.work')
  or public.has_permission('production.approve') or public.has_permission('production.manage')
$$;
revoke execute on function public.om_production_can_read() from public,anon;
grant execute on function public.om_production_can_read() to authenticated;

create policy om_production_routes_read on public.om_production_routes for select to authenticated
 using(public.can_access_unit(company_id,business_unit_id) and public.om_production_can_read());
create policy om_production_route_stages_read on public.om_production_route_stages for select to authenticated
 using(public.can_access_unit(company_id,business_unit_id) and public.om_production_can_read());
create policy om_production_holidays_read on public.om_production_holidays for select to authenticated
 using(public.can_access_unit(company_id,business_unit_id) and public.om_production_can_read());
create policy om_production_modules_read on public.om_production_modules for select to authenticated
 using(public.can_access_unit(company_id,business_unit_id) and public.om_production_can_read());
create policy om_production_stages_read on public.om_production_stages for select to authenticated
 using(public.can_access_unit(company_id,business_unit_id) and public.om_production_can_read());
create policy om_production_events_read on public.om_production_events for select to authenticated
 using(public.can_access_unit(company_id,business_unit_id) and public.om_production_can_read());
create policy om_production_assignments_read on public.om_production_assignments for select to authenticated
 using(public.can_access_unit(company_id,business_unit_id) and public.om_production_can_read());

revoke all on public.om_production_routes,public.om_production_route_stages,public.om_production_holidays,
 public.om_production_modules,public.om_production_stages,public.om_production_events,public.om_production_assignments from public,anon,authenticated;
grant select on public.om_production_routes,public.om_production_route_stages,public.om_production_holidays,
 public.om_production_modules,public.om_production_stages,public.om_production_events,public.om_production_assignments to authenticated;
grant select,insert,update,delete on public.om_production_routes,public.om_production_route_stages,public.om_production_holidays,
 public.om_production_modules,public.om_production_stages,public.om_production_events,public.om_production_assignments to service_role;

-- ---------- Datos iniciales: procedimiento de fabricación y feriados ----------
insert into public.om_production_routes(company_id,business_unit_id,code,name,kind,allows_bathroom,sort_order)
select bu.company_id,bu.id,v.code,v.name,v.kind,v.bath,v.ord
from public.business_units bu cross join (values
 ('A','Tipo A — Módulo con plancha acanalada','module',true,1),
 ('B','Tipo B — Módulo con panel isopol','module',true,2),
 ('C','Tipo C — Módulo con siding','module',true,3),
 ('D','Tipo D — Bodega','module',false,4),
 ('BANO','Adicional: baño interior','addon',false,9)) as v(code,name,kind,bath,ord)
where bu.code='OM'
on conflict(business_unit_id,code) do nothing;

insert into public.om_production_route_stages(company_id,business_unit_id,route_id,position,name,standard_days)
select r.company_id,r.business_unit_id,r.id,v.pos,v.name,v.days
from public.om_production_routes r join public.business_units bu on bu.id=r.business_unit_id and bu.code='OM'
join (values
 ('A',1,'Estructura de perfil: chasis + terciado estructural',2.0),
 ('A',2,'Colocación de planchas acanaladas',2.0),
 ('A',3,'Contenedor: tabiquería metalcon + volcanita',3.0),
 ('A',4,'Instalación eléctrica y cielo',1.0),
 ('A',5,'Piso, ventanas y puertas',1.0),
 ('A',6,'Terminaciones y pintura',1.0),
 ('A',7,'Techado',0.5),
 ('B',1,'Estructura de perfil: chasis + terciado estructural',2.0),
 ('B',2,'Contenedor terminado con panel isopol',2.0),
 ('B',3,'Instalación eléctrica y cielo',1.0),
 ('B',4,'Terminaciones',1.0),
 ('C',1,'Estructura de perfil: chasis + terciado estructural',2.0),
 ('C',2,'Metalcon, volcanita y siding',4.0),
 ('C',3,'Instalación eléctrica y cielo',1.0),
 ('C',4,'Piso, ventanas y puertas',1.0),
 ('C',5,'Terminaciones y techado',1.0),
 ('D',1,'Estructura de perfil: chasis + terciado estructural',2.0),
 ('D',2,'Colocación de planchas acanaladas y techado',2.0),
 ('D',3,'Instalación de puerta y piso',1.0),
 ('BANO',1,'Baño: división metalcon con volcanita + piso vinílico',1.0),
 ('BANO',2,'Baño: instalación de artefactos sanitarios',1.0),
 ('BANO',3,'Baño: puerta, ventanas y terminaciones',1.0),
 ('BANO',4,'Baño: puesta en marcha y correcciones',1.0)) as v(code,pos,name,days) on v.code=r.code
on conflict(route_id,position) do nothing;

-- Feriados de Chile en días hábiles (revisables desde la configuración de producción).
insert into public.om_production_holidays(company_id,business_unit_id,holiday,name)
select bu.company_id,bu.id,v.d::date,v.n
from public.business_units bu cross join (values
 ('2026-12-08','Inmaculada Concepción'),
 ('2026-12-25','Navidad'),
 ('2027-01-01','Año Nuevo'),
 ('2027-03-26','Viernes Santo'),
 ('2027-05-21','Día de las Glorias Navales'),
 ('2027-06-21','Día de los Pueblos Indígenas'),
 ('2027-06-28','San Pedro y San Pablo'),
 ('2027-07-16','Virgen del Carmen'),
 ('2027-10-11','Encuentro de Dos Mundos'),
 ('2027-11-01','Día de Todos los Santos'),
 ('2027-12-08','Inmaculada Concepción')) as v(d,n)
where bu.code='OM'
on conflict do nothing;

-- ---------- Funciones internas ----------
-- Estado de una etapa según su última marca vigente (la marca «join» no cambia el estado).
create function public.om_production_stage_status(p_stage uuid) returns text
language sql stable security definer set search_path='' as $$
 select coalesce((
  select case e.kind when 'start' then 'in_progress' when 'resume' then 'in_progress' when 'stop' then 'stopped'
   when 'finish' then 'waiting_approval' when 'approve' then 'approved' when 'observe' then 'observed' end
  from public.om_production_events e
  where e.stage_id=p_stage and e.voided_at is null and e.kind<>'join'
  order by e.occurred_at desc,e.seq desc limit 1),'pending')
$$;
-- Etapa en curso del módulo: la primera (por orden) que aún no tiene V°B°.
create function public.om_production_current_stage(p_module uuid) returns uuid
language sql stable security definer set search_path='' as $$
 select s.id from public.om_production_stages s
 where s.module_id=p_module and public.om_production_stage_status(s.id)<>'approved'
 order by s.position limit 1
$$;
revoke execute on function public.om_production_stage_status(uuid),public.om_production_current_stage(uuid) from public,anon,authenticated;

-- ---------- Gestión: crear módulos, etapas adicionales, anular, feriados ----------
create function public.om_production_create_modules(p_project uuid,p_payload jsonb) returns int
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); u public.business_units; pr public.om_projects; rt public.om_production_routes; bath public.om_production_routes;
 v_qty int:=coalesce(nullif(p_payload->>'quantity','')::int,1);
 v_bath boolean:=coalesce((p_payload->>'has_bathroom')::boolean,false);
 v_label text:=left(nullif(btrim(coalesce(p_payload->>'label','')),''),80); v_short text;
 v_line uuid:=nullif(p_payload->>'quotation_line_id','')::uuid; ln public.om_quotation_lines;
 v_next int; mid uuid; i int;
begin
 if me is null or not public.has_permission('production.manage') then raise exception 'Sin autorizacion'; end if;
 u:=public.om_supply_unit();
 select * into pr from public.om_projects where id=p_project and business_unit_id=u.id and deleted_at is null for update;
 if pr.id is null then raise exception 'Proyecto no encontrado'; end if;
 if pr.status not in('pending','manufacturing','installation') then raise exception 'El proyecto no esta activo'; end if;
 select * into rt from public.om_production_routes where business_unit_id=u.id and code=upper(coalesce(p_payload->>'route_code','')) and kind='module' and active;
 if rt.id is null then raise exception 'Elige el tipo de modulo'; end if;
 if v_qty not between 1 and 20 then raise exception 'Se pueden crear entre 1 y 20 modulos a la vez'; end if;
 if v_line is not null then
  select * into ln from public.om_quotation_lines where id=v_line;
  if ln.id is null or pr.quotation_id is null or ln.quotation_id<>pr.quotation_id then raise exception 'Esa linea no pertenece a la cotizacion del proyecto'; end if;
  -- Nombre corto: lo que va antes del «—» de la descripción, cortado en palabra completa.
  v_short:=btrim((regexp_split_to_array(btrim(ln.description),'\s+[—–]\s+'))[1]);
  if length(v_short)>80 then v_short:=regexp_replace(left(v_short,79),'\s+\S*$','')||'…'; end if;
  v_label:=coalesce(v_label,nullif(v_short,''));
 end if;
 if v_bath and not rt.allows_bathroom then raise exception 'Este tipo de modulo no lleva bano'; end if;
 if v_bath then
  select * into bath from public.om_production_routes where business_unit_id=u.id and code='BANO' and active;
  if bath.id is null then raise exception 'No esta configurado el adicional de bano'; end if;
 end if;
 select coalesce(max(module_number),0)+1 into v_next from public.om_production_modules where project_id=pr.id;
 for i in 1..v_qty loop
  insert into public.om_production_modules(company_id,business_unit_id,project_id,project_number,project_name,module_number,code,label,quotation_line_id,sold_description,route_id,route_name,has_bathroom,created_by)
  values(u.company_id,u.id,pr.id,pr.project_number,pr.name,v_next,coalesce(pr.project_number,'PRY')||'-M'||v_next,v_label,ln.id,left(btrim(ln.description),500),rt.id,rt.name,v_bath,me)
  returning id into mid;
  insert into public.om_production_stages(company_id,business_unit_id,module_id,position,name,standard_days,source,created_by)
  select u.company_id,u.id,mid,rs.position,rs.name,rs.standard_days,'route',me
  from public.om_production_route_stages rs where rs.route_id=rt.id order by rs.position;
  if v_bath then
   insert into public.om_production_stages(company_id,business_unit_id,module_id,position,name,standard_days,source,created_by)
   select u.company_id,u.id,mid,(select max(position) from public.om_production_stages where module_id=mid)+rs.position,rs.name,rs.standard_days,'bathroom',me
   from public.om_production_route_stages rs where rs.route_id=bath.id order by rs.position;
  end if;
  v_next:=v_next+1;
 end loop;
 return v_qty;
end $$;

-- Lo vendido en la cotización del proyecto y cuántos módulos activos ya se crearon por cada línea.
create function public.om_production_project_lines(p_project uuid) returns table(id uuid,line_position int,description text,quantity numeric,modules_created int)
language plpgsql stable security definer set search_path='' as $$
declare u public.business_units; pr public.om_projects;
begin
 if not(public.has_permission('production.manage') or public.has_permission('production.view')) then raise exception 'Sin autorizacion'; end if;
 u:=public.om_supply_unit();
 select * into pr from public.om_projects p where p.id=p_project and p.business_unit_id=u.id and p.deleted_at is null;
 if pr.id is null or pr.quotation_id is null then return; end if;
 return query select l.id,l.position,l.description,l.quantity,
  (select count(*)::int from public.om_production_modules m where m.quotation_line_id=l.id and m.status='active')
 from public.om_quotation_lines l where l.quotation_id=pr.quotation_id order by l.position;
end $$;

-- Trabajo adicional pedido por el cliente (radier, terraza, etc.): se agrega al final con su plazo estimado.
create function public.om_production_add_extra_stage(p_module uuid,p_name text,p_days numeric) returns uuid
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); u public.business_units; m public.om_production_modules; sid uuid; v_name text:=left(btrim(coalesce(p_name,'')),160);
begin
 if me is null or not(public.has_permission('production.manage') or public.has_permission('production.approve')) then raise exception 'Sin autorizacion'; end if;
 u:=public.om_supply_unit();
 select * into m from public.om_production_modules where id=p_module and business_unit_id=u.id for update;
 if m.id is null then raise exception 'Modulo no encontrado'; end if;
 if m.status<>'active' then raise exception 'El modulo esta anulado'; end if;
 if char_length(v_name)<2 then raise exception 'Escribe el nombre del trabajo adicional'; end if;
 if p_days is null or p_days<=0 or p_days>60 then raise exception 'Indica la duracion estimada en dias (mayor que cero)'; end if;
 insert into public.om_production_stages(company_id,business_unit_id,module_id,position,name,standard_days,source,created_by)
 values(u.company_id,u.id,m.id,(select coalesce(max(position),0)+1 from public.om_production_stages where module_id=m.id),v_name,round(p_days,2),'extra',me)
 returning id into sid;
 return sid;
end $$;

create function public.om_production_cancel_module(p_module uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); u public.business_units; m public.om_production_modules; v_reason text:=left(nullif(btrim(coalesce(p_reason,'')),''),500);
begin
 if me is null or not public.has_permission('production.manage') then raise exception 'Sin autorizacion'; end if;
 u:=public.om_supply_unit();
 select * into m from public.om_production_modules where id=p_module and business_unit_id=u.id for update;
 if m.id is null then raise exception 'Modulo no encontrado'; end if;
 if m.status<>'active' then raise exception 'El modulo ya esta anulado'; end if;
 if v_reason is null or char_length(v_reason)<3 then raise exception 'Indica el motivo de la anulacion'; end if;
 update public.om_production_modules set status='cancelled',cancelled_at=now(),cancelled_by=me,cancel_reason=v_reason where id=m.id;
end $$;

create function public.om_production_set_holiday(p_day date,p_name text,p_remove boolean) returns void
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); u public.business_units; v_name text:=left(btrim(coalesce(p_name,'')),120);
begin
 if me is null or not public.has_permission('production.manage') then raise exception 'Sin autorizacion'; end if;
 u:=public.om_supply_unit();
 if p_day is null then raise exception 'Indica la fecha'; end if;
 if coalesce(p_remove,false) then
  delete from public.om_production_holidays where business_unit_id=u.id and holiday=p_day;
  return;
 end if;
 if char_length(v_name)<2 then raise exception 'Escribe el nombre del feriado'; end if;
 insert into public.om_production_holidays(company_id,business_unit_id,holiday,name) values(u.company_id,u.id,p_day,v_name)
 on conflict(business_unit_id,holiday) do update set name=excluded.name;
end $$;

-- Operadores de la unidad que pueden marcar producción (para asignarlos a un módulo).
create function public.om_production_operators() returns table(id uuid,name text,role_name text)
language plpgsql stable security definer set search_path='' as $$
declare u public.business_units;
begin
 if not(public.has_permission('production.manage') or public.has_permission('production.approve')) then raise exception 'Sin autorizacion'; end if;
 u:=public.om_supply_unit();
 return query select p.id,btrim(coalesce(p.first_name,'')||' '||coalesce(p.last_name,'')),r.name
 from public.profiles p join public.user_business_units ubu on ubu.user_id=p.id and ubu.business_unit_id=u.id
 join public.roles r on r.id=p.role_id
 where p.active and p.deleted_at is null and exists(
  select 1 from public.role_permissions rp join public.permissions k on k.id=rp.permission_id
  where rp.role_id=p.role_id and k.key='production.work' and k.active)
 order by (r.key='production_operator') desc,2;
end $$;

-- Asignar (o quitar) un operador a un módulo. Se avisa al operador asignado.
create function public.om_production_assign(p_module uuid,p_profile uuid,p_remove boolean) returns void
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); u public.business_units; m public.om_production_modules; v_name text;
begin
 if me is null or not(public.has_permission('production.manage') or public.has_permission('production.approve')) then raise exception 'Sin autorizacion'; end if;
 u:=public.om_supply_unit();
 select * into m from public.om_production_modules where id=p_module and business_unit_id=u.id for update;
 if m.id is null then raise exception 'Modulo no encontrado'; end if;
 if coalesce(p_remove,false) then
  update public.om_production_assignments set removed_at=now(),removed_by=me where module_id=m.id and profile_id=p_profile and removed_at is null;
  return;
 end if;
 if m.status<>'active' then raise exception 'El modulo esta anulado'; end if;
 if not exists(select 1 from public.om_production_operators() o where o.id=p_profile) then raise exception 'Esa persona no es operador de produccion en la unidad'; end if;
 if exists(select 1 from public.om_production_assignments where module_id=m.id and profile_id=p_profile and removed_at is null) then
  raise exception 'Ese operador ya esta asignado'; end if;
 select btrim(coalesce(first_name,'')||' '||coalesce(last_name,'')) into v_name from public.profiles where id=p_profile;
 insert into public.om_production_assignments(company_id,business_unit_id,module_id,profile_id,operator_name,assigned_by)
 values(u.company_id,u.id,m.id,p_profile,nullif(v_name,''),me);
 insert into public.notifications(company_id,business_unit_id,recipient_id,event_key,title,body,entity_type,entity_id,created_by)
 values(u.company_id,u.id,p_profile,'production.module_assigned','Te asignaron un módulo',
  'Módulo '||m.code||coalesce(' · '||m.label,'')||' ('||m.project_name||'). Ábrelo desde Producción para iniciar tu etapa.',
  'om_production_module',m.id,me);
end $$;

-- ---------- Operador y encargado: marcas desde el QR ----------
-- p_token: el QR escaneado (obliga a estar frente al módulo). p_stage: la etapa que se ve en pantalla,
-- para no marcar otra si alguien avanzó mientras tanto.
create function public.om_production_act(p_token text,p_stage uuid,p_action text,p_payload jsonb) returns text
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
  -- Termina en .review_assigned: el encargado también recibe correo para dar el V°B°.
  perform public.om_supply_notify(u,'production.approve',me,'production.stage_finished.review_assigned','Etapa terminada, falta V°B°: '||m.code,
   coalesce(nullif(me_name,''),'Un operador')||' terminó «'||st.name||'» del módulo '||m.code||' ('||m.project_name||'). Revísala y da el V°B°.',
   'om_production_module',m.id);
 elsif p_action='stop' then
  -- Termina en .review_assigned para que el aviso también salga por correo (approval_email_outbox).
  perform public.om_supply_notify(u,'production.approve',me,'production.stage_stopped.review_assigned','Etapa detenida: '||m.code,
   coalesce(nullif(me_name,''),'Un operador')||' detuvo «'||st.name||'» del módulo '||m.code||' ('||m.project_name||') por '
    ||case v_reason when 'material' then 'falta de material' when 'clima' then 'clima' else 'ausencia de personal' end||': '||left(v_comment,140),
   'om_production_module',m.id);
 end if;
 v_new:=public.om_production_stage_status(st.id);
 return v_new;
end $$;

-- Corregir la hora de una marca (por ejemplo, alguien olvidó marcar «Terminar»). Queda la marca original anulada.
create function public.om_production_correct_event(p_event uuid,p_new_at timestamptz,p_reason text) returns uuid
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); u public.business_units; e public.om_production_events; v_reason text:=left(nullif(btrim(coalesce(p_reason,'')),''),500);
 v_prev timestamptz; v_next timestamptz; nid uuid;
begin
 if me is null or not(public.has_permission('production.approve') or public.has_permission('production.manage')) then raise exception 'Sin autorizacion'; end if;
 u:=public.om_supply_unit();
 select * into e from public.om_production_events where id=p_event and business_unit_id=u.id;
 if e.id is null or e.voided_at is not null then raise exception 'Marca no encontrada'; end if;
 perform 1 from public.om_production_modules where id=e.module_id for update;
 if e.kind not in('start','stop','resume','finish') then raise exception 'Solo se corrige la hora de inicio, detencion, reanudacion o termino'; end if;
 if v_reason is null or char_length(v_reason)<3 then raise exception 'Indica el motivo de la correccion'; end if;
 if p_new_at is null or p_new_at>now() then raise exception 'La hora corregida no puede ser futura'; end if;
 select max(occurred_at) into v_prev from public.om_production_events
  where stage_id=e.stage_id and voided_at is null and kind<>'join' and id<>e.id and (occurred_at,seq)<(e.occurred_at,e.seq);
 select min(occurred_at) into v_next from public.om_production_events
  where stage_id=e.stage_id and voided_at is null and kind<>'join' and id<>e.id and (occurred_at,seq)>(e.occurred_at,e.seq);
 if v_prev is null and e.kind='start' then
  -- El inicio de una etapa no puede quedar antes del V°B° de la etapa anterior.
  select max(x.occurred_at) into v_prev from public.om_production_events x join public.om_production_stages s on s.id=x.stage_id
  where x.module_id=e.module_id and x.voided_at is null and x.kind='approve'
   and s.position<(select position from public.om_production_stages where id=e.stage_id);
 end if;
 if v_prev is not null and p_new_at<=v_prev then raise exception 'La hora corregida debe quedar despues de la marca anterior'; end if;
 if v_next is not null and p_new_at>=v_next then raise exception 'La hora corregida debe quedar antes de la marca siguiente'; end if;
 update public.om_production_events set voided_at=now(),voided_by=me,void_reason='Corregida: '||v_reason where id=e.id;
 insert into public.om_production_events(company_id,business_unit_id,module_id,stage_id,kind,occurred_at,actor_id,actor_name,reason,comment,corrects_event_id)
 values(e.company_id,e.business_unit_id,e.module_id,e.stage_id,e.kind,p_new_at,e.actor_id,e.actor_name,e.reason,
  left(coalesce(e.comment||' · ','')||'Hora corregida: '||v_reason,500),e.id)
 returning id into nid;
 return nid;
end $$;

revoke execute on function public.om_production_operators(),public.om_production_assign(uuid,uuid,boolean),public.om_production_project_lines(uuid),public.om_production_create_modules(uuid,jsonb),public.om_production_add_extra_stage(uuid,text,numeric),
 public.om_production_cancel_module(uuid,text),public.om_production_set_holiday(date,text,boolean),
 public.om_production_act(text,uuid,text,jsonb),public.om_production_correct_event(uuid,timestamptz,text)
 from public,anon;
grant execute on function public.om_production_operators(),public.om_production_assign(uuid,uuid,boolean),public.om_production_project_lines(uuid),public.om_production_create_modules(uuid,jsonb),public.om_production_add_extra_stage(uuid,text,numeric),
 public.om_production_cancel_module(uuid,text),public.om_production_set_holiday(date,text,boolean),
 public.om_production_act(text,uuid,text,jsonb),public.om_production_correct_event(uuid,timestamptz,text)
 to authenticated;

commit;
