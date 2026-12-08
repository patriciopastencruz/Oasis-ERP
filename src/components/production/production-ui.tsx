import { AlertTriangle, Check, Clock, Pause } from "lucide-react";
import type { ModuleStatus, StageStatus } from "@/modules/production/domain/production";
import { MODULE_STATUS_LABEL, STAGE_STATUS_LABEL } from "@/modules/production/domain/production";

const STAGE_TONE: Record<StageStatus, string> = {
  pending: "bg-slate-100 text-slate-600",
  in_progress: "bg-blue-100 text-blue-800",
  stopped: "bg-red-100 text-red-700",
  waiting_approval: "bg-amber-100 text-amber-800",
  approved: "bg-emerald-100 text-emerald-800",
  observed: "bg-orange-100 text-orange-800",
};
const MODULE_TONE: Record<ModuleStatus, string> = {
  not_started: "bg-slate-100 text-slate-600",
  in_progress: "bg-blue-100 text-blue-800",
  done: "bg-emerald-100 text-emerald-800",
  cancelled: "bg-red-100 text-red-700",
};

export function StageBadge({ status }: { status: StageStatus }) {
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${STAGE_TONE[status]}`}>{STAGE_STATUS_LABEL[status]}</span>;
}

export function ModuleBadge({ status }: { status: ModuleStatus }) {
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${MODULE_TONE[status]}`}>{MODULE_STATUS_LABEL[status]}</span>;
}

type TimelineStage = {
  id: string;
  position: number;
  name: string;
  status: StageStatus;
  workedHours?: number;
  operators?: string[];
};

/** Círculo de una etapa: verde con ✓ aprobada, azul en curso, rojo detenida, ámbar esperando V°B°, naranja observada, gris pendiente. */
const DOT: Record<StageStatus, string> = {
  approved: "border-emerald-600 bg-emerald-600 text-white",
  in_progress: "border-[#0b4f9c] bg-[#0b4f9c] text-white ring-4 ring-blue-200",
  stopped: "border-red-600 bg-red-600 text-white ring-4 ring-red-100",
  waiting_approval: "border-amber-500 bg-amber-500 text-white ring-4 ring-amber-100",
  observed: "border-orange-500 bg-orange-500 text-white ring-4 ring-orange-100",
  pending: "border-slate-300 bg-white text-slate-500",
};

function DotContent({ stage, size }: { stage: TimelineStage; size: number }) {
  switch (stage.status) {
    case "approved":
      return <Check size={size} strokeWidth={3} aria-hidden />;
    case "stopped":
      return <Pause size={size} strokeWidth={3} aria-hidden />;
    case "waiting_approval":
      return <Clock size={size} strokeWidth={3} aria-hidden />;
    case "observed":
      return <AlertTriangle size={size} strokeWidth={3} aria-hidden />;
    default:
      return <span aria-hidden>{stage.position}</span>;
  }
}

/** Línea de tiempo vertical con todas las etapas del módulo y la etapa en curso destacada. */
export function StageTimeline({
  stages,
  currentId,
  formatHours,
}: {
  stages: readonly TimelineStage[];
  currentId?: string | null;
  formatHours?: (hours: number) => string;
}) {
  return (
    <ol className="mt-3">
      {stages.map((s, i) => {
        const current = s.id === currentId;
        const last = i === stages.length - 1;
        return (
          <li key={s.id} className="relative flex gap-3 pb-4 last:pb-0" aria-current={current ? "step" : undefined}>
            {!last && (
              <span
                aria-hidden
                className={`absolute left-[15px] top-8 bottom-0 w-0.5 ${s.status === "approved" ? "bg-emerald-500" : "bg-slate-200"}`}
              />
            )}
            <span
              className={`relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full border-2 text-sm font-bold ${DOT[s.status]}`}
            >
              <DotContent stage={s} size={16} />
            </span>
            <div className={`min-w-0 flex-1 pt-1 ${current ? "" : s.status === "pending" ? "text-[#5c6f85]" : ""}`}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={current ? "font-bold" : "font-medium"}>{s.name}</span>
                {s.status !== "pending" && <StageBadge status={s.status} />}
                {current && s.status === "pending" && <span className="text-xs font-semibold text-[#0b4f9c]">Siguiente</span>}
              </div>
              {((s.workedHours ?? 0) > 0 || (s.operators?.length ?? 0) > 0) && (
                <p className="mt-0.5 text-xs text-[#5c6f85]">
                  {(s.workedHours ?? 0) > 0 && formatHours ? formatHours(s.workedHours!) : ""}
                  {(s.workedHours ?? 0) > 0 && formatHours && (s.operators?.length ?? 0) > 0 ? " · " : ""}
                  {s.operators?.join(", ")}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Versión compacta en una fila: un círculo por etapa, unido por una línea, y el nombre de la etapa en curso. */
export function StageStepper({ stages, currentId }: { stages: readonly TimelineStage[]; currentId?: string | null }) {
  const index = stages.findIndex((s) => s.id === currentId);
  const current = index >= 0 ? stages[index] : null;
  return (
    <div className="mt-3">
      <ol className="flex items-center" aria-label="Etapas del módulo">
        {stages.map((s, i) => (
          <li key={s.id} className={`flex items-center ${i === stages.length - 1 ? "" : "flex-1"}`}>
            <span
              title={`${s.position}. ${s.name} · ${STAGE_STATUS_LABEL[s.status]}`}
              aria-label={`Etapa ${s.position}: ${s.name}, ${STAGE_STATUS_LABEL[s.status]}`}
              aria-current={s.id === currentId ? "step" : undefined}
              className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 text-[11px] font-bold ${DOT[s.status]} ${
                s.id === currentId && s.status === "pending" ? "border-[#0b4f9c] text-[#0b4f9c] ring-4 ring-blue-100" : ""
              }`}
            >
              <DotContent stage={s} size={12} />
            </span>
            {i < stages.length - 1 && (
              <span aria-hidden className={`mx-0.5 h-0.5 flex-1 ${s.status === "approved" ? "bg-emerald-500" : "bg-slate-200"}`} />
            )}
          </li>
        ))}
      </ol>
      <p className="mt-2 text-sm">
        {current ? (
          <>
            <span className="font-semibold">
              Etapa {index + 1} de {stages.length}:
            </span>{" "}
            {current.name}
          </>
        ) : stages.length ? (
          <span className="font-semibold text-emerald-700">Todas las etapas aprobadas</span>
        ) : null}
      </p>
    </div>
  );
}

export function ProgressBar({ value }: { value: number }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-[#0b4f9c]" style={{ width: `${Math.round(value * 100)}%` }} />
    </div>
  );
}

const dateTime = new Intl.DateTimeFormat("es-CL", {
  timeZone: "America/Santiago",
  weekday: "short",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
export function fmtDateTime(value: Date | string | null) {
  if (!value) return "—";
  return dateTime.format(typeof value === "string" ? new Date(value) : value);
}

/** "AAAA-MM-DD" + minuto del día → "lun 21-12 19:00". */
export function fmtEstimate(est: { day: string; minute: number } | null) {
  if (!est) return "—";
  const d = new Date(`${est.day}T12:00:00Z`);
  const wd = d.toLocaleDateString("es-CL", { weekday: "short", timeZone: "UTC" });
  const h = Math.floor(est.minute / 60);
  const m = Math.round(est.minute % 60);
  return `${wd} ${est.day.slice(8, 10)}-${est.day.slice(5, 7)} ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Valor para <input type="datetime-local"> en hora de Santiago. */
export function toLocalInput(value: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Santiago",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(value))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function Flash({ success, error }: { success?: string; error?: string }) {
  const message = success || error;
  if (!message) return null;
  return (
    <p className={`mb-4 rounded-xl p-3 text-sm font-medium ${error ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800"}`}>{message}</p>
  );
}

export const card = "rounded-2xl border border-[#d9dfe6] bg-white p-4 shadow-sm";
export const field = "mt-1 w-full rounded-xl border border-[#d5dce4] bg-white px-3 py-2.5 text-base outline-none focus:border-[#0b4f9c]";
