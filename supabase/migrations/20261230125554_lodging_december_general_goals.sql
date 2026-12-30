begin;

-- Las metas generales (KPIs y reportes semanales) pasan a las del bono de diciembre de 2026.
-- Antes, las metas que regían se guardan como vigencia del bono desde enero de 2026: así el bono de
-- noviembre y anteriores se sigue calculando igual aunque cambien las metas generales.
insert into public.lodging_bonus_period_config(company_id,business_unit_id,effective_from,weights,improvements_weight,occupancy_goal,adr_goal,booking_goal,survey_goal,survey_min_responses,inspection_max_wait_minutes,closing_deadline_hour)
select u.company_id,u.id,date '2026-01-01',c.weights,0,g.occupancy_pct,g.average_rate,g.booking_score,c.survey_goal,c.survey_min_responses,c.inspection_max_wait_minutes,6
from public.business_units u
join public.lodging_bonus_config c on c.business_unit_id=u.id
join public.lodging_report_goals g on g.business_unit_id=u.id
where u.code in('HU','HOC','HOB') and u.deleted_at is null
on conflict(business_unit_id,effective_from) do nothing;

update public.lodging_report_goals g set occupancy_pct=p.occupancy_goal,average_rate=p.adr_goal,booking_score=p.booking_goal,updated_at=now()
from public.lodging_bonus_period_config p
where p.business_unit_id=g.business_unit_id and p.effective_from=date '2026-12-01';

commit;
