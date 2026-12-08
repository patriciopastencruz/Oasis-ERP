import Link from "next/link";
import { notFound } from "next/navigation";
import { card, field, Flash, fmtDateTime, fmtEstimate, ModuleBadge, StageBadge, StageStepper, StageTimeline, toLocalInput } from "@/components/production/production-ui";
import { addExtraStageAction, cancelModuleAction, correctEventAction } from "@/modules/production/application/actions";
import { loadModule, loadOperators, productionContext } from "@/modules/production/application/queries";
import { AssignOperators } from "@/components/production/assign-operators";
import { EVENT_LABEL, STOP_REASONS } from "@/modules/production/domain/production";
import { formatHours } from "@/modules/production/domain/working-time";

export const dynamic = "force-dynamic";

const CORRECTABLE = new Set(["start", "stop", "resume", "finish"]);

export default async function ModuleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id } = await params;
  const q = await searchParams;
  const { ctx, unit, supabase, canApprove, canManage } = await productionContext("production.view", "production.approve", "production.manage");
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const mod = await loadModule(supabase, unit.id, id);
  if (!mod) notFound();
  const { summary } = mod;
  const active = mod.status === "active";
  const canCorrect = canApprove || canManage;
  const operators = canCorrect ? await loadOperators(supabase) : [];

  return (
    <div className="space-y-4">
      <Flash success={q.success} error={q.error} />

      <section className={card}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#5c6f85]">{mod.project_number ?? "Proyecto"} · {mod.project_name}</p>
            <h1 className="mt-1 text-2xl font-bold">{mod.code}{mod.label ? ` · ${mod.label}` : ""}</h1>
            <p className="text-sm text-[#5c6f85]">
              {mod.route_name}
              {mod.has_bathroom ? " · con baño" : ""}
            </p>
          </div>
          <ModuleBadge status={summary.status} />
        </div>
        <StageStepper stages={mod.stages} currentId={summary.current?.id} />
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <Stat label="Horas efectivas trabajadas" value={formatHours(summary.workedHours)} tone={summary.workedHours > summary.standardHours ? "text-red-700" : ""} />
          <Stat label="Estándar del procedimiento" value={`${formatHours(summary.standardHours)} (${(summary.standardHours / 8.5).toLocaleString("es-CL")} días)`} />
          <Stat label="Detenido (material, clima, ausencia)" value={formatHours(summary.stoppedHours)} />
          <Stat label="Esperando V°B° o inicio de etapa" value={formatHours(summary.waitingHours)} />
          <Stat label="Duración total (horas de jornada)" value={summary.firstStart ? formatHours(summary.leadHours) : "—"} />
          <Stat label="Tiempo calendario" value={summary.firstStart ? `${summary.calendarDays.toLocaleString("es-CL", { maximumFractionDigits: 1 })} días` : "—"} />
          <Stat label="Inicio" value={fmtDateTime(summary.firstStart)} />
          <Stat label="Término estimado (según estándar)" value={fmtEstimate(summary.estimatedEnd)} />
          <Stat label="Término real" value={fmtDateTime(summary.end)} />
        </dl>
        <div className="mt-4 flex flex-wrap gap-2 text-sm">
          <a href={`/api/production/labels?module=${mod.id}`} target="_blank" rel="noreferrer" className="rounded-full border px-3 py-1.5 font-semibold">
            Imprimir etiqueta QR
          </a>
          <Link href={`/produccion/m/${mod.qr_token}`} className="rounded-full border px-3 py-1.5 font-semibold">
            Abrir como operador
          </Link>
          {ctx.permissions.has("sales.projects.view") && (
            <Link href={`/sales/projects/${mod.project_id}?tab=produccion`} className="rounded-full border px-3 py-1.5 font-semibold">
              Ver proyecto
            </Link>
          )}
        </div>
        {mod.status === "cancelled" && <p className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">Anulado: {mod.cancel_reason}</p>}
      </section>

      <section className={card}>
        <h2 className="font-bold">Operadores asignados</h2>
        <p className="mb-2 text-xs text-[#5c6f85]">Los operadores asignados ven este módulo al entrar a Producción en su teléfono.</p>
        <AssignOperators
          moduleId={mod.id}
          assignments={mod.assignments}
          operators={operators}
          back={`/produccion/modulos/${mod.id}`}
          editable={canCorrect && active && summary.status !== "done"}
        />
      </section>

      <section className={card}>
        <h2 className="font-bold">Etapas</h2>
        <StageTimeline stages={mod.stages} currentId={summary.current?.id} formatHours={formatHours} />
      </section>

      <section className={`${card} overflow-x-auto`}>
        <h2 className="font-bold">Tiempos por etapa</h2>
        <table className="mt-2 w-full min-w-[640px] text-left text-sm">
          <thead className="text-xs text-[#5c6f85]">
            <tr>
              <th className="py-2">Etapa</th>
              <th>Estado</th>
              <th className="text-right">Estándar</th>
              <th className="text-right">Trabajado</th>
              <th className="text-right">Detenido</th>
              <th className="text-right">Espera V°B°</th>
              <th className="text-right">Espera inicio</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {mod.stages.map((s) => (
              <tr key={s.id}>
                <td className="py-2 pr-2">
                  {s.position}. {s.name}
                  {s.source !== "route" && <span className="ml-1 text-xs text-[#5c6f85]">({s.source === "bathroom" ? "baño" : "adicional"})</span>}
                  {s.reworks > 0 && <span className="ml-1 text-xs text-orange-700">· {s.reworks} corrección(es)</span>}
                  {s.operators.length > 0 && <span className="block text-xs text-[#5c6f85]">{s.operators.join(", ")}</span>}
                </td>
                <td><StageBadge status={s.status} /></td>
                <td className="text-right">{formatHours(s.standardHours)}</td>
                <td className={`text-right font-semibold ${s.workedHours > s.standardHours ? "text-red-700" : ""}`}>{s.workedHours ? formatHours(s.workedHours) : "—"}</td>
                <td className="text-right">{s.stoppedHours ? formatHours(s.stoppedHours) : "—"}</td>
                <td className="text-right">{s.waitingApprovalHours ? formatHours(s.waitingApprovalHours) : "—"}</td>
                <td className="text-right">{s.queueHours ? formatHours(s.queueHours) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className={card}>
        <h2 className="font-bold">Registro de marcas</h2>
        <p className="text-xs text-[#5c6f85]">Las horas las pone el servidor. Una corrección deja la marca original anulada.</p>
        <ol className="mt-3 space-y-3 text-sm">
          {mod.stages.flatMap((s) =>
            s.events.map((e) => (
              <li key={e.id} className={`rounded-xl border p-3 ${e.voided_at ? "opacity-50" : ""}`}>
                <p>
                  <b>{fmtDateTime(e.occurred_at)}</b> · {EVENT_LABEL[e.kind]} · {e.actor_name ?? "—"}
                  {e.voided_at && <span className="ml-1 text-xs font-semibold text-red-700">(anulada)</span>}
                </p>
                <p className="text-xs text-[#5c6f85]">
                  {s.position}. {s.name}
                  {e.reason ? ` · ${STOP_REASONS[e.reason]}` : ""}
                  {e.comment ? ` · ${e.comment}` : ""}
                </p>
                {canCorrect && active && !e.voided_at && CORRECTABLE.has(e.kind) && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-semibold text-[#0b4f9c]">Corregir hora</summary>
                    <form action={correctEventAction} className="mt-2 grid gap-2 sm:grid-cols-[auto_1fr_auto] sm:items-end">
                      <input type="hidden" name="module_id" value={mod.id} />
                      <input type="hidden" name="event_id" value={e.id} />
                      <label className="text-xs font-medium">
                        Hora correcta
                        <input type="datetime-local" name="new_at" required defaultValue={toLocalInput(e.occurred_at)} className={field} />
                      </label>
                      <label className="text-xs font-medium">
                        Motivo
                        <input name="reason" required minLength={3} maxLength={300} placeholder="Olvidó marcar al terminar" className={field} />
                      </label>
                      <button className="rounded-xl bg-[#0b4f9c] px-4 py-2.5 text-sm font-bold text-white">Guardar</button>
                    </form>
                  </details>
                )}
              </li>
            )),
          )}
          {mod.stages.every((s) => s.events.length === 0) && <li className="text-[#5c6f85]">Aún no hay marcas.</li>}
        </ol>
      </section>

      {active && (canManage || canApprove) && (
        <section className={card}>
          <h2 className="font-bold">Agregar trabajo adicional</h2>
          <p className="text-xs text-[#5c6f85]">Obras civiles, radier, terrazas u otros pedidos del cliente. Se agrega al final del módulo.</p>
          <form action={addExtraStageAction} className="mt-2 grid gap-2 sm:grid-cols-[1fr_120px_auto] sm:items-end">
            <input type="hidden" name="module_id" value={mod.id} />
            <label className="text-sm font-medium">
              Actividad
              <input name="name" required minLength={2} maxLength={160} className={field} />
            </label>
            <label className="text-sm font-medium">
              Días estimados
              <input name="days" required inputMode="decimal" pattern="[0-9]+([.,][0-9]+)?" placeholder="1" className={field} />
            </label>
            <button className="rounded-xl bg-[#0b4f9c] px-4 py-2.5 font-bold text-white">Agregar</button>
          </form>
        </section>
      )}

      {active && canManage && (
        <details className={card}>
          <summary className="cursor-pointer font-bold text-red-700">Anular módulo</summary>
          <form action={cancelModuleAction} className="mt-2 space-y-2">
            <input type="hidden" name="module_id" value={mod.id} />
            <label className="block text-sm font-medium">
              Motivo
              <input name="reason" required minLength={3} maxLength={500} className={field} />
            </label>
            <button className="rounded-xl bg-red-600 px-4 py-2.5 font-bold text-white">Anular módulo</button>
          </form>
        </details>
      )}
    </div>
  );
}

function Stat({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <dt className="text-xs text-[#5c6f85]">{label}</dt>
      <dd className={`font-semibold ${tone}`}>{value}</dd>
    </div>
  );
}
