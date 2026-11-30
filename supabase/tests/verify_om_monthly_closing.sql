\set ON_ERROR_STOP on
begin;

select id as company_id from public.companies where code='OASIS' \gset
select id as om_unit_id from public.business_units where company_id=:'company_id' and code='OM' \gset
\set admin_id '00000000-0000-4000-8000-0000000c9001'
\set worker_id '00000000-0000-4000-8000-0000000c9002'

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at) values
 (:'admin_id','authenticated','authenticated','omclose-admin@local.test','x',now(),now(),now()),
 (:'worker_id','authenticated','authenticated','omclose-worker@local.test','x',now(),now(),now());
insert into public.profiles(id,role_id,first_name,last_name,email,job_title,created_by) values
 (:'admin_id',(select id from public.roles where key='superadmin'),'Cierre','Admin','omclose-admin@local.test','Pruebas',:'admin_id'),
 (:'worker_id',(select id from public.roles where key='worker'),'Cierre','Trabajador','omclose-worker@local.test','Pruebas',:'admin_id');
insert into public.user_companies(user_id,company_id) values(:'admin_id',:'company_id'),(:'worker_id',:'company_id');
insert into public.user_business_units(user_id,company_id,business_unit_id) values(:'admin_id',:'company_id',:'om_unit_id'),(:'worker_id',:'company_id',:'om_unit_id');

-- Aislar la unidad.
update public.om_projects set deleted_at=now() where business_unit_id=:'om_unit_id';

create temp table ctx as select
 (date_trunc('month',(now() at time zone 'America/Santiago'))-interval '1 month')::date as m,
 date_trunc('month',(now() at time zone 'America/Santiago'))::date as cur;
grant select on ctx to authenticated;

-- A: se entrega el día 6 del mes; tiene un gasto del mes anterior y otro del mes.
-- B: sigue abierto; gasto del mes y otro del mes siguiente (no cuenta como obra en curso del mes).
-- C: se cancela en el mes con un gasto.
insert into public.om_projects(id,company_id,business_unit_id,name,client_company,responsible_id,net_income,total_commercial,status,actual_end_date,closed_at,created_at,created_by)
select '00000000-0000-4000-8000-0000000c9101',:'company_id',:'om_unit_id','Proyecto A','Cliente A',:'admin_id',1000000,1190000,'done',m+5,now(),m-15,:'admin_id' from ctx;
insert into public.om_projects(id,company_id,business_unit_id,name,client_company,responsible_id,net_income,status,created_at,created_by)
select '00000000-0000-4000-8000-0000000c9102',:'company_id',:'om_unit_id','Proyecto B','Cliente B',:'admin_id',2000000,'manufacturing',m+10,:'admin_id' from ctx;
insert into public.om_projects(id,company_id,business_unit_id,name,client_company,responsible_id,net_income,status,cancelled_at,cancellation_reason,created_at,created_by)
select '00000000-0000-4000-8000-0000000c9103',:'company_id',:'om_unit_id','Proyecto C','Cliente C',:'admin_id',500000,'cancelled',(m+4)::timestamp at time zone 'America/Santiago'+interval '12 hours','Cliente desiste',m+1,:'admin_id' from ctx;
insert into public.om_project_expenses(company_id,business_unit_id,project_id,expense_date,category,description,document_type,net_amount,created_by)
select :'company_id',:'om_unit_id',v.p::uuid,v.d,'materiales','Material','factura',v.n,:'admin_id'
from ctx cross join lateral (values
 ('00000000-0000-4000-8000-0000000c9101',m-10,200000),
 ('00000000-0000-4000-8000-0000000c9101',m+3,100000),
 ('00000000-0000-4000-8000-0000000c9102',m+12,300000),
 ('00000000-0000-4000-8000-0000000c9102',cur,50000),
 ('00000000-0000-4000-8000-0000000c9103',m+4,40000)) as v(p,d,n);

set local role authenticated;
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'admin_id'),true);

do $$
declare om uuid := (select business_unit_id from public.om_projects where id='00000000-0000-4000-8000-0000000c9101');
  m date := (select m from ctx); cur date := (select cur from ctx); s jsonb; t jsonb; failed boolean;
begin
  perform public.om_create_general_expense(om,jsonb_build_object('expense_date',m+2,'category','arriendo','description','Arriendo taller','document_type','factura','net_amount',100000));
  perform public.om_create_project_collection(jsonb_build_object('project_id','00000000-0000-4000-8000-0000000c9101','collection_date',m+1,'kind','anticipo','amount',500000,'payment_method','transferencia'));

  s := public.om_monthly_summary(om,m); t := s->'totals';
  if (t->>'sales')::numeric<>1000000 or (t->>'project_costs')::numeric<>340000 or (t->>'general_expenses')::numeric<>100000
     or (t->>'result')::numeric<>560000 or (t->>'wip')::numeric<>300000 then
    raise exception 'Resultado mal calculado: %', t;
  end if;
  if (t->>'collections')::numeric<>500000 or (t->>'payments')::numeric<>642600 or (t->>'receivable')::numeric<>690000 then
    raise exception 'Caja mal calculada: %', t;
  end if;
  if jsonb_array_length(s->'delivered')<>1 or jsonb_array_length(s->'cancelled')<>1 or jsonb_array_length(s->'wip')<>1 then
    raise exception 'Listas de proyectos mal armadas: %', s;
  end if;

  -- El mes en curso no se cierra.
  failed := false;
  begin perform public.om_monthly_close(om,cur,null);
  exception when others then failed := sqlerrm like 'El mes todavia no termina%'; end;
  if not failed then raise exception 'Se cerró el mes en curso'; end if;

  perform public.om_monthly_close(om,m,'Cierre de prueba');
  failed := false;
  begin perform public.om_monthly_close(om,m,null);
  exception when others then failed := sqlerrm like 'El mes ya esta cerrado%'; end;
  if not failed then raise exception 'Se cerró dos veces el mismo mes'; end if;

  -- Un mes cerrado no admite gastos ni cobros nuevos.
  failed := false;
  begin perform public.om_create_general_expense(om,jsonb_build_object('expense_date',m+20,'category','otros','description','Tarde','net_amount',1000));
  exception when others then failed := sqlerrm like 'Ese mes ya esta cerrado%'; end;
  if not failed then raise exception 'Se registró un gasto en un mes cerrado'; end if;
end $$;

-- A se reabre y se vuelve a entregar este mes con un gasto adicional: solo cuenta la diferencia.
reset role;
update public.om_projects set actual_end_date=(select cur from ctx) where id='00000000-0000-4000-8000-0000000c9101';
insert into public.om_project_expenses(company_id,business_unit_id,project_id,expense_date,category,description,document_type,net_amount,created_by)
select :'company_id',:'om_unit_id','00000000-0000-4000-8000-0000000c9101',cur,'materiales','Ajuste','factura',50000,:'admin_id' from ctx;
set local role authenticated;
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'admin_id'),true);

do $$
declare om uuid := (select business_unit_id from public.om_projects where id='00000000-0000-4000-8000-0000000c9101');
  m date := (select m from ctx); cur date := (select cur from ctx); s jsonb; d jsonb; failed boolean;
begin
  s := public.om_monthly_summary(om,cur);
  select x into d from jsonb_array_elements(s->'delivered') x where x->>'project_id'='00000000-0000-4000-8000-0000000c9101';
  if d is null or (d->>'income')::numeric<>0 or (d->>'cost')::numeric<>50000 or not (d->>'adjustment')::boolean then
    raise exception 'La reentrega no reconoce solo la diferencia: %', d;
  end if;

  failed := false;
  begin perform public.om_monthly_reopen(om,m,' ');
  exception when others then failed := sqlerrm like 'Debes indicar el motivo%'; end;
  if not failed then raise exception 'Se reabrió sin motivo'; end if;
  perform public.om_monthly_reopen(om,m,'Corrección');
  if (select status from public.om_monthly_closings where business_unit_id=om and month=m)<>'reopened' then
    raise exception 'El mes no quedó reabierto';
  end if;
end $$;

-- Sin permiso no se ve el cierre.
select set_config('request.jwt.claims',format('{"sub":"%s","role":"authenticated"}',:'worker_id'),true);
do $$
declare failed boolean := false;
begin
  begin perform public.om_monthly_summary((select business_unit_id from public.om_projects where id='00000000-0000-4000-8000-0000000c9101'),(select m from ctx));
  exception when others then failed := sqlerrm like 'Sin autorizacion%'; end;
  if not failed then raise exception 'Un usuario sin permiso vio el cierre'; end if;
  if exists(select 1 from public.om_monthly_closings) then raise exception 'RLS dejó ver cierres sin permiso'; end if;
end $$;

select 'OK verify_om_monthly_closing';
rollback;
