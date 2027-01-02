import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { addDays, defaultClosingDate, santiagoToday } from "../domain/daily-closing";
import { loadGroupWeeklyReport } from "./group-weekly-queries";
import { combineTotals, type OpsKpis } from "../domain/ops-kpis";
import { SUPPORT_REFERENCE_UNIT } from "../domain/support-bonus";
import {
  DEFAULT_BONUS_WEIGHTS,
  DEFAULT_CLOSING_DEADLINE_HOUR,
  DEFAULT_INSPECTION_MAX_WAIT,
  bookingReadingCutoff,
  cappedOccupancyPct,
  closingDeadline,
  computeBonus,
  isWeekendDay,
  lastDueClosingDay,
  type BonusInput,
  type BonusWeights,
} from "../domain/reception-bonus";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Unit = { id: string; code: string; name: string };

const santiagoDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date(iso));

export function monthBounds(month: string) {
  const start = `${month}-01`;
  const next = new Date(`${start}T12:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const end = addDays(next.toISOString().slice(0, 10), -1);
  return { start, end };
}

export type BonusConfig = {
  pool: number;
  weights: BonusWeights;
  surveyGoal: number;
  surveyMinResponses: number;
  inspectionMaxWait: number;
  configured: boolean;
  /** Hora (Santiago) del día siguiente hasta la que un cierre diario cuenta a tiempo. */
  closingDeadlineHour: number;
  /** Peso de las mejoras (opcional); 0 si el mes no las tiene. */
  improvementsWeight: number;
  /** Metas propias de la vigencia del mes (null = se usan las metas generales del hostal). */
  periodGoals: { occupancyPct: number | null; averageRate: number | null; bookingScore: number | null } | null;
  /** Primer día de la vigencia de metas que rige el mes, si hay una. */
  periodFrom: string | null;
};

const defaultConfig: BonusConfig = {
  pool: 0,
  weights: DEFAULT_BONUS_WEIGHTS,
  surveyGoal: 4,
  surveyMinResponses: 5,
  inspectionMaxWait: DEFAULT_INSPECTION_MAX_WAIT,
  configured: false,
  closingDeadlineHour: DEFAULT_CLOSING_DEADLINE_HOUR,
  improvementsWeight: 0,
  periodGoals: null,
  periodFrom: null,
};

export type SavedBonus = { points: number; amount: number; gateApplied: boolean; savedAt: string; poolAmount: number };

/** Bono de recepción del mes para cada hostal, calculado con los datos de hoy. */
export async function loadReceptionBonus(supabase: Supabase, units: Unit[], month: string) {
  const today = santiagoToday();
  const { start, end } = monthBounds(month);
  const provisional = end >= today;
  const reference = provisional ? today : end;
  const workingDay = defaultClosingDate();
  return Promise.all(units.map((unit) => loadUnit(supabase, unit, month, start, reference, workingDay, provisional)));
}

async function loadUnit(supabase: Supabase, unit: Unit, month: string, start: string, reference: string, workingDay: string, provisional: boolean) {
  // Metas y reglas con vigencia: rige la más reciente que empezó hasta el primer día del mes (noviembre no cambia).
  const [report, periodRes] = await Promise.all([
    loadGroupWeeklyReport(supabase, [unit], reference, workingDay),
    supabase
      .from("lodging_bonus_period_config")
      .select("effective_from,weights,improvements_weight,occupancy_goal,adr_goal,booking_goal,survey_goal,survey_min_responses,inspection_max_wait_minutes,closing_deadline_hour")
      .eq("business_unit_id", unit.id)
      .lte("effective_from", start)
      .order("effective_from", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (periodRes.error) throw periodRes.error;
  const h = report.hostels[0];
  const period = periodRes.data;
  const deadlineHour = period ? Number(period.closing_deadline_hour) : DEFAULT_CLOSING_DEADLINE_HOUR;
  const lastDue = lastDueClosingDay(reference, deadlineHour);

  const [configRes, savedRes, closingsRes, surveysRes, bookingRes, adjustmentsRes] = await Promise.all([
    supabase
      .from("lodging_bonus_config")
      .select("pool_amount,weights,survey_goal,survey_min_responses,inspection_max_wait_minutes")
      .eq("business_unit_id", unit.id)
      .maybeSingle(),
    supabase
      .from("lodging_bonus_results")
      .select("points,amount,gate_applied,saved_at,pool_amount")
      .eq("business_unit_id", unit.id)
      .eq("month", start)
      .maybeSingle(),
    supabase
      .from("lodging_daily_closings")
      .select("closing_date,first_issued_at")
      .eq("business_unit_id", unit.id)
      .eq("status", "issued")
      .gte("closing_date", start)
      .lte("closing_date", lastDue),
    supabase
      .from("lodging_satisfaction_surveys")
      .select("created_at,cleanliness,comfort,staff,value_for_money")
      .eq("business_unit_id", unit.id)
      .gte("created_at", `${start}T00:00:00Z`)
      .lt("created_at", `${addDays(reference, 1)}T06:00:00Z`),
    // Cada mes usa el último puntaje de Booking registrado hasta su cierre.
    supabase
      .from("lodging_review_scores")
      .select("recorded_on,score")
      .eq("business_unit_id", unit.id)
      .eq("source", "booking")
      .lte("recorded_on", bookingReadingCutoff(reference))
      .order("recorded_on", { ascending: false })
      .limit(1)
      .maybeSingle(),
    // Correcciones de administración del mes (orden o Booking dados por cumplidos, mejoras aprobadas), visibles en el reporte.
    supabase
      .from("lodging_bonus_adjustments")
      .select("kind,reason")
      .eq("business_unit_id", unit.id)
      .eq("month", start)
      .in("kind", ["order_met", "improvements_met", "booking_met"])
      .is("voided_at", null),
  ]);
  for (const r of [configRes, closingsRes, surveysRes, bookingRes, adjustmentsRes]) if (r.error) throw r.error;
  const adjustmentReason = (kind: string) => ((adjustmentsRes.data ?? []).find((a) => a.kind === kind)?.reason as string | undefined) ?? null;
  const orderCorrection = adjustmentReason("order_met");
  const improvementsApproval = adjustmentReason("improvements_met");
  const bookingCorrection = adjustmentReason("booking_met");

  const c = configRes.data;
  const base: BonusConfig = c
    ? {
        ...defaultConfig,
        pool: Number(c.pool_amount),
        weights: { ...DEFAULT_BONUS_WEIGHTS, ...(c.weights as Partial<BonusWeights>) },
        surveyGoal: Number(c.survey_goal),
        surveyMinResponses: Number(c.survey_min_responses),
        inspectionMaxWait: Number(c.inspection_max_wait_minutes),
        configured: true,
      }
    : defaultConfig;
  const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  // La vigencia del mes reemplaza pesos, metas y plazos; el monto del bono (pool) sigue siendo el configurado.
  const config: BonusConfig = period
    ? {
        ...base,
        weights: { ...DEFAULT_BONUS_WEIGHTS, ...(period.weights as Partial<BonusWeights>) },
        improvementsWeight: Number(period.improvements_weight),
        surveyGoal: Number(period.survey_goal),
        surveyMinResponses: Number(period.survey_min_responses),
        inspectionMaxWait: Number(period.inspection_max_wait_minutes),
        closingDeadlineHour: deadlineHour,
        periodGoals: { occupancyPct: numOrNull(period.occupancy_goal), averageRate: numOrNull(period.adr_goal), bookingScore: numOrNull(period.booking_goal) },
        periodFrom: period.effective_from as string,
      }
    : base;
  const goals = {
    occupancyPct: config.periodGoals?.occupancyPct ?? h.goals.occupancyPct,
    averageRate: config.periodGoals?.averageRate ?? h.goals.averageRate,
    bookingScore: config.periodGoals?.bookingScore ?? h.goals.bookingScore,
  };

  const bookingReading = bookingRes.data ? { recordedOn: bookingRes.data.recorded_on as string, score: Number(bookingRes.data.score) } : null;

  // Los mismos 6 indicadores de todo el mes o solo de sábados y domingos (evaluación de la persona de apoyo).
  const weekendDates: string[] = [];
  for (let d = start; d <= reference; d = addDays(d, 1)) if (isWeekendDay(d)) weekendDates.push(d);
  const wantWeekend = unit.code === SUPPORT_REFERENCE_UNIT;
  const weekendInspections =
    wantWeekend && h.inspections.available && h.inspections.enabled
      ? await Promise.all(weekendDates.map((d) => supabase.rpc("lodging_ops_kpis", { target_unit: unit.id, from_date: d, to_date: d })))
      : null;

  const firstIssued = new Map((closingsRes.data ?? []).map((c) => [c.closing_date, c.first_issued_at as string | null]));
  const evaluate = (weekendOnly: boolean) => {
    const inScope = (day: string) => !weekendOnly || isWeekendDay(day);
    let dueDays = 0;
    for (let d = start; d <= lastDue; d = addDays(d, 1)) if (inScope(d)) dueDays++;

    const surveys = (surveysRes.data ?? []).filter((s) => {
      const day = santiagoDay(s.created_at);
      return day >= start && day <= reference && inScope(day);
    });
    const surveyAvg = surveys.length
      ? surveys.reduce((sum, s) => sum + (s.cleanliness + s.comfort + s.staff + s.value_for_money) / 4, 0) / surveys.length
      : null;

    // Cierres: cada día vencido debe haberse emitido por primera vez antes de que terminara su día de trabajo,
    // lo haya hecho la recepcionista o la persona de apoyo.
    const lateDays: number[] = [];
    let onTimeClosings = 0;
    for (let d = start; d <= lastDue; d = addDays(d, 1)) {
      if (!inScope(d)) continue;
      const issuedAt = firstIssued.get(d) ?? null;
      if (issuedAt !== null && new Date(issuedAt).getTime() < closingDeadline(d, config.closingDeadlineHour).getTime()) onTimeClosings++;
      else lateDays.push(Number(d.slice(8)));
    }
    // Saldos: estadías ya terminadas con deuda, sin contar las de empresa que paga después.
    const unpaid = h.balances.rows.filter((r) => !r.postpaid_company && r.check_out <= lastDue && inScope(r.check_out));
    const unpaidTotal = unpaid.reduce((sum, r) => sum + r.balance, 0);

    const days = h.month.days.filter((d) => inScope(d.date));
    const soldNights = days.reduce((sum, d) => sum + d.sold, 0);
    const soldRevenue = days.reduce((sum, d) => sum + d.soldRevenue, 0);

    const insp = h.inspections;
    const weekendKpis = weekendInspections && weekendInspections.every((r) => !r.error) ? combineTotals(weekendInspections.map((r) => r.data as OpsKpis)) : null;
    const inspections: BonusInput["inspections"] =
      weekendOnly && insp.available && insp.enabled
        ? {
            cleanings: weekendKpis ? weekendKpis.cleanings : null,
            inspected: weekendKpis ? weekendKpis.inspected : 0,
            avgWaitMinutes: weekendKpis ? weekendKpis.avgWaitMinutes : null,
            maxWaitMinutes: config.inspectionMaxWait,
          }
        : {
            cleanings: insp.available && insp.enabled ? insp.cleanings : null,
            inspected: insp.available ? insp.inspectedCleanings : 0,
            avgWaitMinutes: insp.available ? insp.avgWaitMinutes : null,
            maxWaitMinutes: config.inspectionMaxWait,
          };

    const input: BonusInput = {
      pool: config.pool,
      weights: config.weights,
      occupancy: { value: weekendOnly ? cappedOccupancyPct(days, h.month.totalRooms) : cappedOccupancyPct(h.month.days, h.month.totalRooms), goal: goals.occupancyPct },
      adr: weekendOnly
        ? { value: soldNights ? soldRevenue / soldNights : null, goal: goals.averageRate }
        : { value: h.month.soldNights ? h.month.adr : null, goal: goals.averageRate },
      booking: {
        value: bookingReading ? bookingReading.score : null,
        goal: goals.bookingScore,
      },
      survey: { value: surveyAvg, goal: config.surveyGoal, responses: surveys.length, minResponses: config.surveyMinResponses },
      inspections,
      order: {
        closings: dueDays > 0 ? { due: dueDays, onTime: onTimeClosings, lateDays } : null,
        balances: { count: unpaid.length, total: unpaidTotal },
      },
      // La corrección del orden es del bono de recepción del hostal; la evaluación de fin de semana de la persona de apoyo no la usa.
      orderCorrection: weekendOnly ? null : orderCorrection,
      bookingCorrection: weekendOnly ? null : bookingCorrection,
      // Las mejoras (opcional) son del bono de recepción del hostal, no de la evaluación de fin de semana.
      improvements: !weekendOnly && config.improvementsWeight > 0 ? { weight: config.improvementsWeight, approvedReason: improvementsApproval } : null,
    };
    return { input, result: computeBonus(input), counts: { dueDays, surveyResponses: surveys.length } };
  };
  const { input, result, counts } = evaluate(false);
  const weekend = wantWeekend ? evaluate(true) : null;
  const saved: SavedBonus | null = savedRes.data
    ? {
        points: Number(savedRes.data.points),
        amount: Number(savedRes.data.amount),
        gateApplied: savedRes.data.gate_applied,
        savedAt: savedRes.data.saved_at,
        poolAmount: Number(savedRes.data.pool_amount),
      }
    : null;
  return {
    unit,
    month,
    monthStart: start,
    reference,
    provisional,
    config,
    input,
    orderCorrection,
    bookingCorrection,
    improvementsApproval,
    goals,
    bookingRecordedOn: bookingReading?.recordedOn ?? null,
    result,
    saved,
    counts,
    weekend,
  };
}

export type UnitBonus = Awaited<ReturnType<typeof loadUnit>>;
