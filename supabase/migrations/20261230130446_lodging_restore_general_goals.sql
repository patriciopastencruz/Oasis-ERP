begin;

-- Solo diciembre cambia: el bono de diciembre ya tiene sus metas propias (vigencia 2026-12-01). Las metas
-- generales, que usan los reportes de cualquier mes, vuelven a las anteriores (guardadas en la vigencia 2026-01-01).
update public.lodging_report_goals g set occupancy_pct=p.occupancy_goal,average_rate=p.adr_goal,booking_score=p.booking_goal,updated_at=now()
from public.lodging_bonus_period_config p
where p.business_unit_id=g.business_unit_id and p.effective_from=date '2026-01-01';

commit;
