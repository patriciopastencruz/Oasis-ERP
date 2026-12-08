import { addEffectiveHours, effectiveHours, effectiveHoursOfIntervals, HOURS_PER_WORKDAY } from "./working-time";

export type EventKind = "start" | "join" | "stop" | "resume" | "finish" | "approve" | "observe";
export type StopReason = "material" | "clima" | "ausencia";
export type StageStatus = "pending" | "in_progress" | "stopped" | "waiting_approval" | "approved" | "observed";

export const STOP_REASONS: Record<StopReason, string> = {
  material: "Falta de material",
  clima: "Clima",
  ausencia: "Ausencia de personal",
};

export const STAGE_STATUS_LABEL: Record<StageStatus, string> = {
  pending: "Pendiente",
  in_progress: "En curso",
  stopped: "Detenida",
  waiting_approval: "Esperando V°B°",
  approved: "Aprobada",
  observed: "Observada",
};

export const EVENT_LABEL: Record<EventKind, string> = {
  start: "Inició",
  join: "Se unió",
  stop: "Detuvo",
  resume: "Reanudó",
  finish: "Terminó",
  approve: "V°B° aprobado",
  observe: "Observó",
};

export type ProductionEvent = {
  id: string;
  seq: number;
  stage_id: string;
  kind: EventKind;
  occurred_at: string;
  actor_id: string;
  actor_name: string | null;
  reason: StopReason | null;
  comment: string | null;
  voided_at: string | null;
};

export type Interval = { from: Date; to: Date | null };

export type StageInput = {
  id: string;
  position: number;
  name: string;
  standard_days: number;
  source: "route" | "bathroom" | "extra";
};

export type StageSummary = StageInput & {
  status: StageStatus;
  standardHours: number;
  workedHours: number;
  stoppedHours: number;
  waitingApprovalHours: number;
  /** Horas efectivas entre el V°B° de la etapa anterior y el inicio de esta. */
  queueHours: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  approvedAt: Date | null;
  reworks: number;
  operators: string[];
  stops: Array<{ from: Date; to: Date | null; reason: StopReason; comment: string | null }>;
  events: ProductionEvent[];
};

function byTime(a: ProductionEvent, b: ProductionEvent) {
  return a.occurred_at === b.occurred_at ? a.seq - b.seq : Date.parse(a.occurred_at) - Date.parse(b.occurred_at);
}

/** Estado de la etapa según su última marca vigente (igual que om_production_stage_status en la base). */
export function stageStatus(events: readonly ProductionEvent[]): StageStatus {
  const last = events
    .filter((e) => !e.voided_at && e.kind !== "join")
    .sort(byTime)
    .at(-1);
  switch (last?.kind) {
    case "start":
    case "resume":
      return "in_progress";
    case "stop":
      return "stopped";
    case "finish":
      return "waiting_approval";
    case "approve":
      return "approved";
    case "observe":
      return "observed";
    default:
      return "pending";
  }
}

/** Tramos de trabajo, de detención y de espera del V°B° de una etapa. */
export function stageIntervals(events: readonly ProductionEvent[]) {
  const work: Interval[] = [];
  const stops: StageSummary["stops"] = [];
  const waiting: Interval[] = [];
  let openWork: Date | null = null;
  let openWait: Date | null = null;
  for (const e of events.filter((x) => !x.voided_at && x.kind !== "join").sort(byTime)) {
    const at = new Date(e.occurred_at);
    if (e.kind === "start" || e.kind === "resume") {
      if (e.kind === "resume") {
        const stop = stops.at(-1);
        if (stop && !stop.to) stop.to = at;
      }
      openWork ??= at;
    } else if (e.kind === "stop" || e.kind === "finish") {
      if (openWork) work.push({ from: openWork, to: at });
      openWork = null;
      if (e.kind === "stop") stops.push({ from: at, to: null, reason: e.reason ?? "material", comment: e.comment });
      else openWait = at;
    } else if (e.kind === "approve" || e.kind === "observe") {
      if (openWait) waiting.push({ from: openWait, to: at });
      openWait = null;
    }
  }
  if (openWork) work.push({ from: openWork, to: null });
  if (openWait) waiting.push({ from: openWait, to: null });
  return { work, stops, waiting };
}

export function summarizeStages(
  stages: readonly StageInput[],
  events: readonly ProductionEvent[],
  holidays: ReadonlySet<string>,
  now: Date,
): StageSummary[] {
  const ordered = [...stages].sort((a, b) => a.position - b.position);
  let previousApproval: Date | null = null;
  return ordered.map((stage) => {
    const own = events.filter((e) => e.stage_id === stage.id).sort(byTime);
    const valid = own.filter((e) => !e.voided_at);
    const { work, stops, waiting } = stageIntervals(valid);
    const startedAt = valid.find((e) => e.kind === "start");
    const finishedAt = valid.filter((e) => e.kind === "finish").at(-1);
    const approvedAt = valid.filter((e) => e.kind === "approve").at(-1);
    const started = startedAt ? new Date(startedAt.occurred_at) : null;
    const queueHours = previousApproval ? effectiveHours(previousApproval, started ?? now, holidays) : 0;
    const status = stageStatus(valid);
    previousApproval = approvedAt ? new Date(approvedAt.occurred_at) : null;
    return {
      ...stage,
      status,
      standardHours: stage.standard_days * HOURS_PER_WORKDAY,
      workedHours: effectiveHoursOfIntervals(work, holidays, now),
      stoppedHours: effectiveHoursOfIntervals(stops, holidays, now),
      waitingApprovalHours: effectiveHoursOfIntervals(waiting, holidays, now),
      queueHours,
      startedAt: started,
      finishedAt: finishedAt ? new Date(finishedAt.occurred_at) : null,
      approvedAt: approvedAt ? new Date(approvedAt.occurred_at) : null,
      reworks: valid.filter((e) => e.kind === "observe").length,
      operators: [
        ...new Set(
          valid.filter((e) => e.kind === "start" || e.kind === "join" || e.kind === "resume").map((e) => e.actor_name ?? "Sin nombre"),
        ),
      ],
      stops,
      events: own,
    };
  });
}

export type ModuleStatus = "not_started" | "in_progress" | "done" | "cancelled";

export const MODULE_STATUS_LABEL: Record<ModuleStatus, string> = {
  not_started: "Sin iniciar",
  in_progress: "En producción",
  done: "Terminado",
  cancelled: "Anulado",
};

export function summarizeModule(
  stages: StageSummary[],
  cancelled: boolean,
  holidays: ReadonlySet<string>,
  now: Date,
) {
  const current = stages.find((s) => s.status !== "approved") ?? null;
  const firstStart = stages.find((s) => s.startedAt)?.startedAt ?? null;
  const done = stages.length > 0 && !current;
  const end = done ? stages.at(-1)!.approvedAt : null;
  const status: ModuleStatus = cancelled ? "cancelled" : done ? "done" : firstStart ? "in_progress" : "not_started";
  const standardHours = stages.reduce((s, x) => s + x.standardHours, 0);
  const workedHours = stages.reduce((s, x) => s + x.workedHours, 0);
  const stoppedHours = stages.reduce((s, x) => s + x.stoppedHours, 0);
  const waitingHours = stages.reduce((s, x) => s + x.waitingApprovalHours + x.queueHours, 0);
  const leadHours = firstStart ? effectiveHours(firstStart, end ?? now, holidays) : 0;
  const estimatedEnd = firstStart ? addEffectiveHours(firstStart, standardHours, holidays) : null;
  const progress = stages.length ? stages.filter((s) => s.status === "approved").length / stages.length : 0;
  return {
    status,
    current,
    firstStart,
    end,
    standardHours,
    workedHours,
    stoppedHours,
    waitingHours,
    leadHours,
    calendarDays: firstStart ? ((end ?? now).getTime() - firstStart.getTime()) / 86_400_000 : 0,
    estimatedEnd,
    progress,
  };
}

/** Acciones que puede hacer quien escaneó el QR, según el estado de la etapa en curso y sus permisos. */
export function availableActions(
  status: StageStatus,
  perms: { work: boolean; approve: boolean },
  alreadyInStage: boolean,
): Array<"start" | "join" | "stop" | "resume" | "finish" | "approve" | "observe"> {
  const actions: Array<"start" | "join" | "stop" | "resume" | "finish" | "approve" | "observe"> = [];
  if (perms.work) {
    if (status === "pending" || status === "observed") actions.push("start");
    if (status === "in_progress") {
      actions.push("finish");
      if (!alreadyInStage) actions.push("join");
      actions.push("stop");
    }
    if (status === "stopped") actions.push("resume");
  }
  if (perms.approve && status === "waiting_approval") actions.push("approve", "observe");
  return actions;
}

/** Mensajes de la base (sin tildes) en español legible. */
export function productionErrorMessage(message: string): string {
  const map: Array<[RegExp, string]> = [
    [/Sin autorizacion/, "No tienes permiso para hacer esto."],
    [/Modulo no encontrado/, "No se encontró el módulo. Revisa que el QR sea el correcto."],
    [/El modulo esta anulado/, "Este módulo está anulado."],
    [/Esa etapa ya no es la etapa en curso/, "La etapa cambió mientras tanto. Vuelve a escanear el QR."],
    [/La etapa ya fue iniciada/, "La etapa ya fue iniciada."],
    [/Ya estas registrado/, "Ya estás registrado en esta etapa."],
    [/Elige el motivo/, "Elige el motivo de la detención."],
    [/Explica la detencion/, "Explica la detención (por ejemplo, qué material falta)."],
    [/Escribe que hay que corregir/, "Escribe qué hay que corregir."],
    [/no esta esperando/, "La etapa no está esperando V°B°."],
    [/Solo se puede terminar/, "Solo se puede terminar una etapa en curso."],
    [/Solo se puede detener/, "Solo se puede detener una etapa en curso."],
    [/no esta detenida/, "La etapa no está detenida."],
    [/no lleva bano/, "Este tipo de módulo no lleva baño."],
    [/Elige el tipo de modulo/, "Elige el tipo de módulo."],
    [/entre 1 y 20 modulos/, "Se pueden crear entre 1 y 20 módulos a la vez."],
    [/El proyecto no esta activo/, "El proyecto no está activo."],
    [/hora corregida no puede ser futura/, "La hora corregida no puede ser futura."],
    [/debe quedar despues/, "La hora corregida debe quedar después de la marca anterior."],
    [/debe quedar antes/, "La hora corregida debe quedar antes de la marca siguiente."],
    [/motivo de la correccion/, "Indica el motivo de la corrección."],
    [/motivo de la anulacion/, "Indica el motivo de la anulación."],
    [/trabajo adicional/, "Escribe el nombre del trabajo adicional."],
    [/duracion estimada/, "Indica la duración estimada en días (mayor que cero)."],
    [/nombre del feriado/, "Escribe el nombre del feriado."],
    [/ya esta asignado/, "Ese operador ya está asignado a este módulo."],
    [/no es operador de produccion/, "Esa persona no tiene el rol de operador de producción en Oasis Modulares."],
    [/no pertenece a la cotizacion/, "Esa línea no pertenece a la cotización del proyecto."],
  ];
  return map.find(([re]) => re.test(message))?.[1] ?? "No se pudo completar la acción. Intenta nuevamente.";
}

/**
 * Sugiere el tipo de fabricación a partir de lo escrito en la cotización
 * («acanalada» → A, «isopol» → B, «siding» → C, «bodega» → D) y si lleva baño.
 * Es solo una sugerencia: la persona la confirma o la corrige.
 */
export function suggestRoute(description: string): { code: "A" | "B" | "C" | "D" | null; bathroom: boolean } {
  const text = description
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  const code = /\bbodega/.test(text)
    ? "D"
    : /isopol|panel\s+sip|termopanel/.test(text)
      ? "B"
      : /siding/.test(text)
        ? "C"
        : /acanalad|zinc|plancha/.test(text)
          ? "A"
          : null;
  const bathroom = code !== "D" && /\bbano|\bwc\b|sanitari/.test(text) && !/sin\s+bano/.test(text);
  return { code, bathroom };
}
