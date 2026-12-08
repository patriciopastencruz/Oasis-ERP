import Link from "next/link";
import { notFound } from "next/navigation";
import { card, field, Flash, fmtDateTime, ProgressBar, StageBadge } from "@/components/production/production-ui";
import { productionActAction } from "@/modules/production/application/actions";
import { loadModuleByToken, productionContext } from "@/modules/production/application/queries";
import { availableActions, STOP_REASONS } from "@/modules/production/domain/production";
import { formatHours } from "@/modules/production/domain/working-time";

export const dynamic = "force-dynamic";

/** Lo que se abre al escanear el QR pegado en el módulo. */
export default async function ScanPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { token } = await params;
  const q = await searchParams;
  const { ctx, unit, supabase, canView, canWork, canApprove } = await productionContext();
  const mod = await loadModuleByToken(supabase, unit.id, token);
  if (!mod) notFound();

  const { summary } = mod;
  const stage = summary.current;
  const index = stage ? mod.stages.findIndex((s) => s.id === stage.id) + 1 : mod.stages.length;
  const lastStart = stage?.events.filter((e) => !e.voided_at && e.kind === "start").at(-1);
  const alreadyIn = Boolean(
    stage &&
      lastStart &&
      stage.events.some(
        (e) => !e.voided_at && e.actor_id === ctx.user.id && ["start", "join", "resume"].includes(e.kind) && e.occurred_at >= lastStart.occurred_at,
      ),
  );
  const actions = stage && mod.status === "active" ? availableActions(stage.status, { work: canWork, approve: canApprove }, alreadyIn) : [];
  const openStop = stage?.stops.at(-1)?.to === null ? stage.stops.at(-1) : null;

  const hidden = (action: string) => (
    <>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="stage_id" value={stage?.id ?? ""} />
      <input type="hidden" name="action" value={action} />
    </>
  );
  const big = "w-full rounded-2xl px-4 py-4 text-lg font-bold text-white shadow";

  return (
    <div className="space-y-4">
      <Flash success={q.success} error={q.error} />

      <section className={card}>
        <p className="text-xs font-semibold uppercase tracking-wider text-[#5c6f85]">{mod.project_number ?? "Proyecto"} · {mod.project_name}</p>
        <h1 className="mt-1 text-2xl font-bold">{mod.code}{mod.label ? ` · ${mod.label}` : ""}</h1>
        <p className="mt-1 text-sm text-[#5c6f85]">
          {mod.route_name}
          {mod.has_bathroom ? " · con baño" : ""}
        </p>
        <div className="mt-3 flex items-center gap-3">
          <ProgressBar value={summary.progress} />
          <span className="shrink-0 text-sm font-semibold">
            {summary.status === "done" ? "Terminado" : `Etapa ${index} de ${mod.stages.length}`}
          </span>
        </div>
      </section>

      {mod.status === "cancelled" && <p className="rounded-xl bg-red-50 p-3 text-sm font-medium text-red-700">Este módulo está anulado: {mod.cancel_reason}</p>}

      {summary.status === "done" && mod.status === "active" && (
        <section className={`${card} text-center`}>
          <p className="text-lg font-bold text-emerald-700">Módulo terminado</p>
          <p className="mt-1 text-sm text-[#5c6f85]">
            {formatHours(summary.workedHours)} efectivas de trabajo · estándar {formatHours(summary.standardHours)}
          </p>
        </section>
      )}

      {stage && mod.status === "active" && (
        <section className={card}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#5c6f85]">Etapa en curso</p>
              <h2 className="mt-1 text-xl font-bold">{stage.name}</h2>
            </div>
            <StageBadge status={stage.status} />
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-[#5c6f85]">Tiempo estándar</dt>
              <dd className="font-semibold">{formatHours(stage.standardHours)}</dd>
            </div>
            <div>
              <dt className="text-[#5c6f85]">Trabajado</dt>
              <dd className={`font-semibold ${stage.workedHours > stage.standardHours ? "text-red-700" : ""}`}>{formatHours(stage.workedHours)}</dd>
            </div>
            {stage.startedAt && (
              <div>
                <dt className="text-[#5c6f85]">Inició</dt>
                <dd className="font-semibold">{fmtDateTime(stage.startedAt)}</dd>
              </div>
            )}
            {stage.operators.length > 0 && (
              <div>
                <dt className="text-[#5c6f85]">Operadores</dt>
                <dd className="font-semibold">{stage.operators.join(", ")}</dd>
              </div>
            )}
          </dl>
          {openStop && (
            <p className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-800">
              Detenida por {STOP_REASONS[openStop.reason].toLowerCase()} desde {fmtDateTime(openStop.from)}
              {openStop.comment ? `: ${openStop.comment}` : ""}
            </p>
          )}
          {stage.status === "observed" && (
            <p className="mt-3 rounded-xl bg-orange-50 p-3 text-sm text-orange-900">
              Observada por el encargado: {stage.events.filter((e) => !e.voided_at && e.kind === "observe").at(-1)?.comment}. Corrige y vuelve a iniciarla.
            </p>
          )}

          <div className="mt-4 space-y-3">
            {actions.includes("start") && (
              <form action={productionActAction}>
                {hidden("start")}
                <button className={`${big} bg-[#0b4f9c]`}>{stage.status === "observed" ? "Iniciar corrección" : "Iniciar etapa"}</button>
              </form>
            )}
            {actions.includes("resume") && (
              <form action={productionActAction}>
                {hidden("resume")}
                <button className={`${big} bg-[#0b4f9c]`}>Reanudar etapa</button>
              </form>
            )}
            {actions.includes("finish") && (
              <form action={productionActAction}>
                {hidden("finish")}
                <button className={`${big} bg-emerald-600`}>Terminar etapa</button>
              </form>
            )}
            {actions.includes("join") && (
              <form action={productionActAction}>
                {hidden("join")}
                <button className="w-full rounded-2xl border-2 border-[#0b4f9c] px-4 py-3 font-bold text-[#0b4f9c]">Unirme a esta etapa</button>
              </form>
            )}
            {actions.includes("approve") && (
              <form action={productionActAction}>
                {hidden("approve")}
                <button className={`${big} bg-emerald-600`}>Dar V°B° y habilitar la etapa siguiente</button>
              </form>
            )}
            {actions.includes("observe") && (
              <details className="rounded-2xl border border-orange-200 bg-orange-50 p-3">
                <summary className="cursor-pointer font-bold text-orange-900">Observar (hay que corregir)</summary>
                <form action={productionActAction} className="mt-3 space-y-2">
                  {hidden("observe")}
                  <label className="block text-sm font-medium">
                    ¿Qué hay que corregir?
                    <textarea name="comment" required minLength={3} maxLength={500} rows={3} className={field} />
                  </label>
                  <button className="w-full rounded-xl bg-orange-600 px-4 py-3 font-bold text-white">Enviar observación</button>
                </form>
              </details>
            )}
            {actions.includes("stop") && (
              <details className="rounded-2xl border border-red-200 bg-red-50 p-3">
                <summary className="cursor-pointer font-bold text-red-800">Detener por un problema</summary>
                <form action={productionActAction} className="mt-3 space-y-2">
                  {hidden("stop")}
                  <label className="block text-sm font-medium">
                    Motivo
                    <select name="reason" required className={field} defaultValue="">
                      <option value="" disabled>
                        Elige el motivo
                      </option>
                      {Object.entries(STOP_REASONS).map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm font-medium">
                    Explica (por ejemplo, qué material falta)
                    <textarea name="comment" required minLength={3} maxLength={500} rows={3} className={field} />
                  </label>
                  <p className="text-xs text-red-900">El tiempo detenido no se cuenta en la etapa. Colación y descansos no se marcan.</p>
                  <button className="w-full rounded-xl bg-red-600 px-4 py-3 font-bold text-white">Detener etapa</button>
                </form>
              </details>
            )}
            {actions.length === 0 && stage.status === "waiting_approval" && (
              <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Esperando el V°B° del encargado de obra.</p>
            )}
            {actions.length === 0 && stage.status !== "waiting_approval" && (
              <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-700">No tienes acciones disponibles en esta etapa.</p>
            )}
          </div>
        </section>
      )}

      <section className={card}>
        <h2 className="font-bold">Etapas</h2>
        <ol className="mt-2 divide-y text-sm">
          {mod.stages.map((s) => (
            <li key={s.id} className={`flex items-center justify-between gap-3 py-2 ${s.id === stage?.id ? "font-semibold" : ""}`}>
              <span className="min-w-0">
                {s.position}. {s.name}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {s.workedHours > 0 && <span className="text-xs text-[#5c6f85]">{formatHours(s.workedHours)}</span>}
                <StageBadge status={s.status} />
              </span>
            </li>
          ))}
        </ol>
        {(canView || canApprove) && (
          <Link href={`/produccion/modulos/${mod.id}`} className="mt-3 inline-block text-sm font-semibold text-[#0b4f9c]">
            Ver detalle y tiempos →
          </Link>
        )}
      </section>
    </div>
  );
}
