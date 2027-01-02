import { addDays, clp, santiagoToday } from "./daily-closing";

/**
 * Bono mensual de recepción por cumplimiento de metas (un monto fijo por hostal).
 * Ocupación, venta promedio, Booking, aseo (inspecciones) y orden administrativo
 * son de cumple o no cumple, sin término medio. La encuesta QR da la mitad de su
 * peso por reunir el mínimo de evaluaciones y la otra mitad por llegar al
 * promedio meta. Si 3 o más indicadores no se cumplen no hay bono. Si un indicador no se puede evaluar (sin meta o sin
 * datos suficientes) se deja fuera y su peso se reparte entre los demás, para no
 * premiar ni castigar por falta de información.
 */

export const BONUS_INDICATORS = [
  { key: "occupancy", label: "Ocupación del mes" },
  { key: "adr", label: "Venta promedio por habitación" },
  { key: "booking", label: "Puntaje de Booking" },
  { key: "survey", label: "Satisfacción de huéspedes (QR)" },
  { key: "inspections", label: "Aseo: inspección completa y a tiempo" },
  { key: "order", label: "Orden administrativo" },
] as const;

export type BonusKey = (typeof BONUS_INDICATORS)[number]["key"];

/**
 * Implementación de mejoras: indicador opcional (decoración, mejora de la experiencia del huésped). No se evalúa
 * solo: cuenta cuando administración aprueba el informe con fotos, antes y después, explicación y costo de inversión.
 * Su peso no sale del reparto de los demás indicadores y, si no hay informe aprobado, nunca cuenta como incumplido.
 */
export const IMPROVEMENTS_KEY = "improvements" as const;
export const IMPROVEMENTS_LABEL = "Implementación de mejoras (opcional)";
export type BonusWeights = Record<BonusKey, number>;

export const DEFAULT_BONUS_WEIGHTS: BonusWeights = {
  occupancy: 20,
  adr: 20,
  booking: 25,
  survey: 10,
  inspections: 10,
  order: 15,
};

/** Sábado o domingo (fecha AAAA-MM-DD, sin hora). */
export const isWeekendDay = (date: string) => {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  return dow === 0 || dow === 6;
};

/** Cada día cuenta como máximo 110% de ocupación: una reventa no infla el premio. */
export const OCCUPANCY_DAY_CAP = 1.1;
/** Tiempo máximo, en minutos, entre terminar el aseo y la inspección (promedio del mes). */
export const DEFAULT_INSPECTION_MAX_WAIT = 70;
/** Si no se cumple ningún criterio de orden, el bono completo se reduce a la mitad. */
export const GATE_MULTIPLIER = 0.5;
/** Con tantos indicadores o más sin cumplir (de los evaluados), no hay bono de desempeño. */
export const MAX_MISSED_INDICATORS = 3;

export type BonusStatus = "met" | "half" | "miss" | "na";

export type BonusInput = {
  pool: number;
  weights: BonusWeights;
  /** % de ocupación del mes (cada día con tope) y meta. */
  occupancy: { value: number | null; goal: number | null };
  adr: { value: number | null; goal: number | null };
  /** Último puntaje de Booking registrado hasta el cierre del mes. */
  booking: { value: number | null; goal: number | null };
  survey: { value: number | null; goal: number; responses: number; minResponses: number };
  /** Aseos terminados en el mes, cuántos se inspeccionaron y el tiempo promedio hasta la inspección. */
  inspections: { cleanings: number | null; inspected: number; avgWaitMinutes: number | null; maxWaitMinutes: number };
  order: {
    /** Cierres diarios vencidos, cuántos se emitieron a tiempo y cuáles no (días del mes). */
    closings: { due: number; onTime: number; lateDays: number[] } | null;
    /** Estadías ya terminadas con saldo por cobrar (sin contar las de empresa a crédito). */
    balances: { count: number; total: number } | null;
  };
  /** Corrección de administración: motivo por el que el orden administrativo se da por cumplido este mes. */
  orderCorrection?: string | null;
  /** Corrección de administración: motivo por el que el puntaje de Booking se da por cumplido este mes. */
  bookingCorrection?: string | null;
  /** Mejoras (opcional): peso del indicador (0 = no existe ese mes) y el motivo de aprobación, si administración la dio. */
  improvements?: { weight: number; approvedReason: string | null } | null;
};

export type BonusCriterion = { label: string; ok: boolean; text: string };

export type BonusRow = {
  key: BonusKey | typeof IMPROVEMENTS_KEY;
  label: string;
  weight: number;
  /** Peso con el que cuenta realmente, una vez repartidos los indicadores no evaluados. */
  effectiveWeight: number;
  value: number | null;
  goal: number | null;
  status: BonusStatus;
  factor: number;
  earned: number;
  note: string | null;
  /** Administración dio el indicador por cumplido: se muestra «Corregido» y suma sus puntos completos. */
  corrected: boolean;
  /** Criterios de cumple / no cumple de los indicadores sin término medio. */
  criteria: BonusCriterion[];
};

/**
 * Ocupación del mes (0-100) con cada día limitado a `cap`. Cada día se mide contra las habitaciones disponibles
 * ese día (`capacity`); si no viene, contra `totalRooms`. Un día sin habitaciones disponibles no cuenta.
 */
export function cappedOccupancyPct(days: { occupied: number; capacity?: number }[], totalRooms: number, cap = OCCUPANCY_DAY_CAP) {
  const counted = days.filter((d) => (d.capacity ?? totalRooms) > 0);
  if (!counted.length) return null;
  const sum = counted.reduce((s, d) => s + Math.min(d.occupied / (d.capacity ?? totalRooms), cap), 0);
  return (sum / counted.length) * 100;
}

/** 1 si alcanza la meta, 0,5 si llega al 90% o más de ella, 0 si no. */
export function tierFactor(value: number, goal: number) {
  if (goal <= 0) return 1;
  const ratio = value / goal;
  return ratio + 1e-9 >= 1 ? 1 : ratio + 1e-9 >= 0.9 ? 0.5 : 0;
}

function santiagoOffsetMinutes(at: Date) {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: "America/Santiago", timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = part?.match(/GMT([+-])(\d{2}):(\d{2})/);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** Hora (Santiago) del día siguiente hasta la que un cierre diario cuenta a tiempo, hasta noviembre de 2026. */
export const DEFAULT_CLOSING_DEADLINE_HOUR = 6;

/**
 * Plazo del cierre de un día: `hour` (06:00 por defecto, hora de Santiago) del día siguiente.
 * Un cierre emitido por primera vez después está atrasado.
 */
export function closingDeadline(closingDate: string, hour = DEFAULT_CLOSING_DEADLINE_HOUR) {
  const next = new Date(`${closingDate}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const localDeadline = Date.UTC(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate(), hour, 0, 0);
  let instant = new Date(localDeadline - santiagoOffsetMinutes(new Date(localDeadline)) * 60_000);
  instant = new Date(localDeadline - santiagoOffsetMinutes(instant) * 60_000);
  return instant;
}

/**
 * Último día de trabajo cuyo plazo de cierre ya venció (hora `hour` del día siguiente), sin pasar de `reference`.
 * Un día cuyo plazo aún corre no cuenta como atrasado: todavía puede emitirse a tiempo.
 */
export function lastDueClosingDay(reference: string, hour = DEFAULT_CLOSING_DEADLINE_HOUR, now = new Date()) {
  let day = addDays(santiagoToday(now), -1);
  while (closingDeadline(day, hour).getTime() > now.getTime()) day = addDays(day, -1);
  return reference < day ? reference : day;
}

/**
 * Hasta qué fecha se busca el puntaje de Booking de un mes: su último día (o hoy, si aún corre), para que las
 * lecturas posteriores no cambien un mes cerrado. Los meses hasta noviembre de 2026 quedan con la lectura
 * vigente al 30-11-2026, con la que se calcularon.
 */
export function bookingReadingCutoff(reference: string) {
  return reference > "2026-11-30" ? reference : "2026-11-30";
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function computeBonus(input: BonusInput) {
  const row = (
    key: BonusKey,
    value: number | null,
    goal: number | null,
    evaluate: () => { factor: number; note?: string; criteria?: BonusCriterion[]; corrected?: boolean } | { na: string },
  ): BonusRow => {
    const label = BONUS_INDICATORS.find((i) => i.key === key)!.label;
    const base = { key, label, weight: input.weights[key], effectiveWeight: 0, value, goal, earned: 0 };
    const out = evaluate();
    if ("na" in out) return { ...base, status: "na", factor: 0, note: out.na, criteria: [], corrected: false };
    return {
      ...base,
      factor: out.factor,
      status: out.factor === 1 ? "met" : out.factor === 0.5 ? "half" : "miss",
      note: out.note ?? null,
      corrected: out.corrected ?? false,
      criteria: out.criteria ?? [],
    };
  };

  const o = input.occupancy;
  const a = input.adr;
  const b = input.booking;
  const s = input.survey;
  const i = input.inspections;
  const ord = input.order;

  const rows: BonusRow[] = [
    row("occupancy", o.value, o.goal, () =>
      o.goal === null ? { na: "Sin meta de ocupación" } : o.value === null ? { na: "Sin datos del mes" } : { factor: o.value + 1e-9 >= o.goal ? 1 : 0 },
    ),
    row("adr", a.value, a.goal, () =>
      a.goal === null ? { na: "Sin meta de venta promedio" } : a.value === null ? { na: "Sin datos del mes" } : { factor: a.value + 1e-9 >= a.goal ? 1 : 0 },
    ),
    row("booking", b.value, b.goal, () => {
      if (b.goal === null) return { na: "Sin meta de puntaje" };
      // Se conserva el puntaje real en la fila: solo cambia el resultado.
      if (input.bookingCorrection?.trim()) return { factor: 1, corrected: true };
      return b.value === null ? { na: "Sin puntaje registrado" } : { factor: b.value + 1e-9 >= b.goal ? 1 : 0 };
    }),
    row("survey", s.value, s.goal, () => {
      const enough = s.responses >= s.minResponses;
      const good = enough && s.value !== null && s.value + 1e-9 >= s.goal;
      const fmt = (n: number) => n.toLocaleString("es-CL", { maximumFractionDigits: 2 });
      const criteria: BonusCriterion[] = [
        { label: `Al menos ${s.minResponses} evaluaciones`, ok: enough, text: `${s.responses} evaluaciones` },
        {
          label: `Promedio de ${fmt(s.goal)} o más`,
          ok: good,
          text:
            s.value === null
              ? "sin evaluaciones"
              : enough
                ? `promedio ${fmt(s.value)}`
                : `promedio ${fmt(s.value)}, no cuenta con menos de ${s.minResponses} evaluaciones`,
        },
      ];
      return { factor: (enough ? 0.5 : 0) + (good ? 0.5 : 0), criteria };
    }),
    row("inspections", i.avgWaitMinutes, i.maxWaitMinutes, () => {
      if (i.cleanings === null || i.cleanings === 0) return { na: "Sin aseos terminados en el mes" };
      const allInspected = i.inspected >= i.cleanings;
      const onTime = i.avgWaitMinutes !== null && i.avgWaitMinutes <= i.maxWaitMinutes;
      const criteria: BonusCriterion[] = [
        { label: "Todos los aseos inspeccionados", ok: allInspected, text: `${i.inspected} de ${i.cleanings} aseos` },
        {
          label: `Inspección dentro de ${i.maxWaitMinutes} min`,
          ok: onTime,
          text: i.avgWaitMinutes === null ? "sin inspecciones" : `promedio ${i.avgWaitMinutes} min`,
        },
      ];
      return { factor: allInspected && onTime ? 1 : 0, criteria };
    }),
    row("order", null, null, () => {
      const criteria: BonusCriterion[] = [];
      if (ord.closings && ord.closings.due > 0) {
        const late = ord.closings.due - ord.closings.onTime;
        criteria.push({
          label: "Cierres diarios a tiempo",
          ok: late === 0,
          text:
            late === 0
              ? `${ord.closings.due} de ${ord.closings.due} días`
              : `${ord.closings.onTime} de ${ord.closings.due} días (atrasados o sin cerrar: ${ord.closings.lateDays.join(", ")})`,
        });
      }
      if (ord.balances) {
        criteria.push({
          label: "Sin saldos pendientes de estadías terminadas",
          ok: ord.balances.count === 0,
          text: ord.balances.count === 0 ? "ninguno" : `${plural(ord.balances.count, "estadía", "estadías")} por ${clp(ord.balances.total)}`,
        });
      }
      if (!criteria.length) return { na: "Sin datos de orden" };
      const correction = input.orderCorrection?.trim();
      if (correction) return { factor: 1, criteria, corrected: true };
      return { factor: criteria.every((c) => c.ok) ? 1 : 0, criteria };
    }),
  ];

  // Los indicadores base reparten entre sí 100 menos el peso de las mejoras (opcional), que suma aparte si se aprueban.
  const improvementsWeight = Math.max(0, input.improvements?.weight ?? 0);
  const evaluatedWeight = rows.reduce((sum, x) => sum + (x.status === "na" ? 0 : x.weight), 0);
  for (const x of rows) {
    if (x.status === "na" || evaluatedWeight === 0) continue;
    x.effectiveWeight = (x.weight / evaluatedWeight) * (100 - improvementsWeight);
    x.earned = x.effectiveWeight * x.factor;
  }
  if (improvementsWeight > 0) {
    const reason = input.improvements?.approvedReason?.trim();
    rows.push({
      key: IMPROVEMENTS_KEY,
      label: IMPROVEMENTS_LABEL,
      weight: improvementsWeight,
      effectiveWeight: reason ? improvementsWeight : 0,
      value: null,
      goal: null,
      status: reason ? "met" : "na",
      factor: reason ? 1 : 0,
      earned: reason ? improvementsWeight : 0,
      note: reason ? null : "Opcional: sin informe aprobado",
      corrected: false,
      criteria: reason ? [{ label: "Informe de mejoras aprobado por administración", ok: true, text: reason }] : [],
    });
  }
  const points = rows.reduce((sum, x) => sum + x.earned, 0);
  const orderRow = rows.find((x) => x.key === "order")!;
  const gateApplied = !input.orderCorrection?.trim() && orderRow.criteria.length > 0 && orderRow.criteria.every((c) => !c.ok);
  const amountBeforeGate = Math.round((input.pool * points) / 100);
  // Indicadores sin cumplir: los que no suman nada. La encuesta con la mitad de sus puntos no cuenta como incumplida,
  // y los no evaluados (sin meta o sin datos) tampoco.
  const missedCount = rows.filter((x) => x.status === "miss").length;
  const blockedByMisses = missedCount >= MAX_MISSED_INDICATORS;
  const amount = blockedByMisses ? 0 : Math.round(amountBeforeGate * (gateApplied ? GATE_MULTIPLIER : 1));
  return { rows, points, evaluatedWeight, gateApplied, amountBeforeGate, amount, missedCount, blockedByMisses };
}

export type BonusResult = ReturnType<typeof computeBonus>;
