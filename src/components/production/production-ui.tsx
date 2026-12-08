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
