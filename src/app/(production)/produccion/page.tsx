import Link from "next/link";
import { QrCode } from "lucide-react";
import {
  card,
  Flash,
  fmtDateTime,
  fmtEstimate,
  ModuleBadge,
  StageBadge,
  StageStepper,
} from "@/components/production/production-ui";
import {
  loadActiveModules,
  loadMyAssignedModules,
  productionContext,
} from "@/modules/production/application/queries";
import { STAGE_STATUS_LABEL } from "@/modules/production/domain/production";
import { formatHours } from "@/modules/production/domain/working-time";

export const dynamic = "force-dynamic";

export default async function ProductionHome({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const q = await searchParams;
  const { ctx, unit, supabase, canView, canApprove, canWork } =
    await productionContext();
  const [modules, assigned] = await Promise.all([
    loadActiveModules(supabase, unit.id),
    canWork
      ? loadMyAssignedModules(supabase, unit.id, ctx.user.id)
      : Promise.resolve([]),
  ]);
  const inProduction = modules.filter(
    (m) => m.summary.status === "in_progress",
  );
  const notStarted = modules.filter((m) => m.summary.status === "not_started");
  const seeAll = canView || canApprove;
  // El operador ve en lo que está trabajando; el encargado y gerencia ven toda la planta.
  const mine = inProduction.filter((m) =>
    m.summary.current?.events.some(
      (e) => !e.voided_at && e.actor_id === ctx.user.id,
    ),
  );
  const assignedIds = new Set(assigned.map((m) => m.id));
  // Lo asignado primero; luego lo que el operador tiene en curso aunque no se lo hayan asignado.
  const myWork = [...assigned, ...mine.filter((m) => !assignedIds.has(m.id))];
  const list = inProduction;
  const toApprove = canApprove
    ? inProduction.filter(
        (m) => m.summary.current?.status === "waiting_approval",
      )
    : [];
  // El encargado no recibe el mensaje de operador sin asignaciones: su trabajo es el V°B°.
  const showMyWork = canWork && (myWork.length > 0 || !seeAll);
  const count = (status: string) =>
    inProduction.filter((m) => m.summary.current?.status === status).length;

  return (
    <div className="space-y-4">
      <Flash success={q.success} error={q.error} />
      <section className={`${card} flex items-center gap-4`}>
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#e8f0fa] text-[#0b4f9c]">
          <QrCode size={26} />
        </span>
        {canApprove && !showMyWork ? (
          <p className="text-sm leading-6">
            Primero ves las etapas que <b>esperan tu V°B°</b>: tócalas para
            aprobar u observar. Debajo está toda la planta. Te llega un correo
            cuando un operador detiene una etapa.
          </p>
        ) : (
          <p className="text-sm leading-6">
            Abre tu módulo desde <b>«Mis módulos asignados»</b> o{" "}
            <b>escanea el QR pegado en el módulo</b> con la cámara del teléfono.
            Colación y descansos no se marcan: el sistema cuenta solo la jornada
            (lun–vie, 9:00–19:00).
          </p>
        )}
      </section>

      {canApprove && (
        <section>
          <h2 className="mb-2 font-bold">Esperan tu V°B°</h2>
          {toApprove.length === 0 && (
            <p className={`${card} text-sm text-[#5c6f85]`}>
              No hay etapas esperando V°B°.
            </p>
          )}
          <div className="space-y-3">
            {toApprove.map((m) => {
              const s = m.summary.current!;
              const who = s.operators.join(", ");
              return (
                <div key={m.id} className={`${card} border-amber-300`}>
                  <p className="truncate text-xs text-[#5c6f85]">
                    {m.project_number ?? "Proyecto"} · {m.project_name}
                  </p>
                  <p className="text-lg font-bold">
                    {m.code}
                    {m.label ? ` · ${m.label}` : ""}
                  </p>
                  <p className="mt-1 text-sm">
                    <span className="font-semibold">{s.name}</span>
                    {who ? ` · terminada por ${who}` : ""}
                    {s.finishedAt ? ` · ${fmtDateTime(s.finishedAt)}` : ""}
                  </p>
                  <Link
                    href={`/produccion/m/${m.qr_token}`}
                    className="mt-3 block rounded-2xl bg-emerald-700 px-4 py-3 text-center font-bold text-white"
                  >
                    Revisar y dar V°B°
                  </Link>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {showMyWork && (
        <section>
          <h2 className="mb-2 font-bold">Mis módulos asignados</h2>
          {myWork.length === 0 && (
            <p className={`${card} text-sm text-[#5c6f85]`}>
              No tienes módulos asignados. Pídele al encargado que te asigne o
              escanea el QR del módulo.
            </p>
          )}
          <div className="space-y-3">
            {myWork.map((m) => {
              const s = m.summary.current;
              const cta =
                s?.status === "pending" || s?.status === "observed"
                  ? "Iniciar etapa"
                  : s?.status === "in_progress"
                    ? "Terminar o detener"
                    : s?.status === "stopped"
                      ? "Reanudar"
                      : "Ver módulo";
              return (
                <div key={m.id} className={card}>
                  <p className="truncate text-xs text-[#5c6f85]">
                    {m.project_number ?? "Proyecto"} · {m.project_name}
                  </p>
                  <p className="text-lg font-bold">
                    {m.code}
                    {m.label ? ` · ${m.label}` : ""}
                  </p>
                  <StageStepper stages={m.stages} currentId={s?.id} />
                  {s && s.status !== "pending" && (
                    <div className="mt-1">
                      <StageBadge status={s.status} />
                    </div>
                  )}
                  <Link
                    href={`/produccion/m/${m.qr_token}`}
                    aria-label={`${cta} en ${m.code}${s ? ` (${STAGE_STATUS_LABEL[s.status]})` : ""}`}
                    className="mt-3 block rounded-2xl bg-[#0b4f9c] px-4 py-3 text-center font-bold text-white"
                  >
                    {cta}
                  </Link>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {seeAll && (
        <section className="grid grid-cols-3 gap-3 text-center">
          {[
            [
              "En curso",
              count("in_progress") + count("observed") + count("pending"),
              "text-blue-800",
            ],
            ["Esperando V°B°", count("waiting_approval"), "text-amber-800"],
            ["Detenidos", count("stopped"), "text-red-700"],
          ].map(([label, n, tone]) => (
            <div key={label as string} className={card}>
              <p className={`text-2xl font-bold ${tone}`}>{n}</p>
              <p className="text-xs text-[#5c6f85]">{label}</p>
            </div>
          ))}
        </section>
      )}

      {seeAll && (
        <section>
          <h2 className="mb-2 font-bold">Módulos en producción</h2>
          {list.length === 0 && (
            <p className={`${card} text-sm text-[#5c6f85]`}>
              No hay módulos en producción.
            </p>
          )}
          <div className="space-y-3">
            {list.map((m) => {
              const s = m.summary.current;
              const late = s && s.workedHours > s.standardHours;
              return (
                <Link
                  key={m.id}
                  href={`/produccion/modulos/${m.id}`}
                  className={`${card} block`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs text-[#5c6f85]">
                        {m.project_name}
                      </p>
                      <p className="font-bold">
                        {m.code}
                        {m.label ? ` · ${m.label}` : ""}
                      </p>
                    </div>
                    {s && <StageBadge status={s.status} />}
                  </div>
                  {s && (
                    <p className="mt-1 text-sm">
                      Trabajado en esta etapa:{" "}
                      <span
                        className={late ? "font-semibold text-red-700" : ""}
                      >
                        {formatHours(s.workedHours)}
                      </span>{" "}
                      de {formatHours(s.standardHours)}
                    </p>
                  )}
                  <StageStepper stages={m.stages} currentId={s?.id} />
                  <p className="mt-1 text-xs text-[#5c6f85]">
                    Término est. {fmtEstimate(m.summary.estimatedEnd)}
                  </p>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {seeAll && notStarted.length > 0 && (
        <section>
          <h2 className="mb-2 font-bold">Por iniciar</h2>
          <div className="space-y-2">
            {notStarted.map((m) => (
              <Link
                key={m.id}
                href={`/produccion/modulos/${m.id}`}
                className={`${card} flex items-center justify-between gap-3`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-xs text-[#5c6f85]">
                    {m.project_name}
                  </span>
                  <span className="font-semibold">{m.code}</span>{" "}
                  <span className="text-sm text-[#5c6f85]">{m.route_name}</span>
                </span>
                <ModuleBadge status="not_started" />
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
