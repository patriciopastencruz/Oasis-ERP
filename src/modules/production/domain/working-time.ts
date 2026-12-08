/**
 * Horas efectivas de producción según la jornada del taller de Oasis Modulares.
 *
 * Jornada: lunes a viernes de 9:00 a 19:00 (hora de Santiago), sin feriados.
 * Colación: 1,5 h, sin horario fijo (normalmente entre 13:00 y 14:00). Se descuenta
 * solo los días en que el trabajo cruzó completo el tramo 13:00–14:00.
 * Un día hábil del procedimiento equivale a 8,5 h efectivas.
 */

export const WORKDAY = {
  startMinute: 9 * 60,
  endMinute: 19 * 60,
  lunchWindowStart: 13 * 60,
  lunchWindowEnd: 14 * 60,
  lunchMinutes: 90,
} as const;

export const HOURS_PER_WORKDAY = (WORKDAY.endMinute - WORKDAY.startMinute - WORKDAY.lunchMinutes) / 60; // 8,5

const TIME_ZONE = "America/Santiago";

const partsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Fecha (AAAA-MM-DD) y minuto del día en Santiago. */
export function santiagoParts(date: Date): { day: string; minute: number } {
  const p = Object.fromEntries(partsFormatter.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    minute: Number(p.hour) * 60 + Number(p.minute) + Number(p.second) / 60,
  };
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function isWorkday(day: string, holidays: ReadonlySet<string>): boolean {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  return dow >= 1 && dow <= 5 && !holidays.has(day);
}

/** Minutos efectivos de un día entre dos minutos del día (ya acotados o no a la jornada). */
export function effectiveMinutesInDay(fromMinute: number, toMinute: number): number {
  const from = Math.max(fromMinute, WORKDAY.startMinute);
  const to = Math.min(toMinute, WORKDAY.endMinute);
  if (to <= from) return 0;
  let minutes = to - from;
  if (from <= WORKDAY.lunchWindowStart && to >= WORKDAY.lunchWindowEnd) minutes -= WORKDAY.lunchMinutes;
  return Math.max(0, minutes);
}

/** Horas efectivas entre dos instantes, contando solo la jornada de días hábiles. */
export function effectiveHours(start: Date, end: Date, holidays: ReadonlySet<string> = new Set()): number {
  if (end.getTime() <= start.getTime()) return 0;
  const a = santiagoParts(start);
  const b = santiagoParts(end);
  let minutes = 0;
  for (let day = a.day; day <= b.day; day = addDays(day, 1)) {
    if (!isWorkday(day, holidays)) continue;
    const from = day === a.day ? a.minute : 0;
    const to = day === b.day ? b.minute : 24 * 60;
    minutes += effectiveMinutesInDay(from, to);
  }
  return minutes / 60;
}

/** Horas efectivas de varios tramos [desde, hasta]; un tramo abierto se mide hasta `now`. */
export function effectiveHoursOfIntervals(
  intervals: ReadonlyArray<{ from: Date; to: Date | null }>,
  holidays: ReadonlySet<string>,
  now: Date,
): number {
  return intervals.reduce((sum, i) => sum + effectiveHours(i.from, i.to ?? now, holidays), 0);
}

const WORK_BLOCKS: ReadonlyArray<[number, number]> = [
  [WORKDAY.startMinute, WORKDAY.lunchWindowStart],
  [WORKDAY.lunchWindowStart + WORKDAY.lunchMinutes, WORKDAY.endMinute],
];

/**
 * Fecha estimada de término: avanza `hours` horas efectivas desde `start`, con la colación
 * en su horario habitual (13:00–14:30). Devuelve el día (AAAA-MM-DD) y el minuto del día.
 */
export function addEffectiveHours(
  start: Date,
  hours: number,
  holidays: ReadonlySet<string> = new Set(),
): { day: string; minute: number } {
  let remaining = Math.max(0, hours) * 60;
  const s = santiagoParts(start);
  let day = s.day;
  let minute = s.minute;
  for (let guard = 0; guard < 3660; guard++) {
    if (isWorkday(day, holidays)) {
      for (const [from, to] of WORK_BLOCKS) {
        const begin = Math.max(from, minute);
        if (begin >= to) continue;
        const available = to - begin;
        if (remaining <= available) return { day, minute: begin + remaining };
        remaining -= available;
      }
    }
    day = addDays(day, 1);
    minute = 0;
  }
  return { day, minute: WORKDAY.startMinute };
}

export function formatHours(hours: number): string {
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, "0")} min`;
}
