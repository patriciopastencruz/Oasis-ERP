import Link from "next/link";
import { Panel } from "@/components/ui/page";
import { inputClass } from "@/modules/sales/ui";
import { createModulesAction } from "@/modules/production/application/actions";
import { loadOperators, loadProjectModules, loadProjectSoldLines, loadRoutes, type Route } from "@/modules/production/application/queries";
import { AssignOperators } from "./assign-operators";
import { suggestRoute } from "@/modules/production/domain/production";
import { formatHours, HOURS_PER_WORKDAY } from "@/modules/production/domain/working-time";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { fmtEstimate, ModuleBadge, ProgressBar, StageBadge } from "./production-ui";

/** Pestaña «Producción» de la ficha del proyecto: módulos, su avance y creación de módulos con QR. */
export async function ProjectProductionPanel({
  projectId,
  unitId,
  canManage,
  canAssign,
  canSee,
  projectOpen,
}: {
  projectId: string;
  unitId: string;
  canManage: boolean;
  canAssign: boolean;
  canSee: boolean;
  projectOpen: boolean;
}) {
  if (!canSee) {
    return (
      <Panel>
        <p className="text-sm text-[#5c6f85]">No tienes permiso para ver la producción de este proyecto.</p>
      </Panel>
    );
  }
  const supabase = await createSupabaseServerClient();
  const [modules, routes, soldLines, operators] = await Promise.all([
    loadProjectModules(supabase, unitId, projectId),
    loadRoutes(supabase, unitId),
    canManage ? loadProjectSoldLines(supabase, projectId) : Promise.resolve([]),
    canAssign ? loadOperators(supabase) : Promise.resolve([]),
  ]);
  const moduleRoutes = routes.filter((r) => r.kind === "module");
  const active = modules.filter((m) => m.status === "active");

  return (
    <div className="space-y-6">
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Módulos en fabricación</h2>
            <p className="text-sm text-[#5c6f85]">
              Cada módulo tiene su QR. El operador lo escanea para iniciar y terminar su etapa; el encargado de obra da el V°B°.
            </p>
          </div>
          {active.length > 0 && (
            <a
              href={`/api/production/labels?project=${projectId}`}
              target="_blank"
              rel="noreferrer"
              className="rounded-xl bg-[var(--oasis-primary)] px-4 py-2 text-sm font-semibold text-white"
            >
              Imprimir etiquetas QR
            </a>
          )}
        </div>
        {modules.length === 0 ? (
          <p className="mt-4 text-sm text-[#5c6f85]">Este proyecto aún no tiene módulos en producción. Inicia la producción desde lo vendido y luego asigna a los operadores.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead className="text-xs text-[#5c6f85]">
                <tr>
                  <th className="py-2">Módulo</th>
                  <th>Estado</th>
                  <th>Operadores</th>
                  <th>Etapa en curso</th>
                  <th className="text-right">Trabajado / estándar</th>
                  <th>Avance</th>
                  <th>Término estimado</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {modules.map((m) => (
                  <tr key={m.id}>
                    <td className="w-72 py-2 pr-3 align-top">
                      <Link href={`/produccion/modulos/${m.id}`} className="whitespace-nowrap font-semibold text-[var(--oasis-primary)]">
                        {m.code}
                      </Link>
                      {m.label && <span className="line-clamp-2 text-[#5c6f85]" title={m.label}>{m.label}</span>}
                      <span className="block text-xs text-[#5c6f85]">
                        {m.route_name}
                        {m.has_bathroom ? " · con baño" : ""}
                      </span>
                    </td>
                    <td className="whitespace-nowrap pr-3"><ModuleBadge status={m.summary.status} /></td>
                    <td className="w-64 py-2 pr-3">
                      <AssignOperators
                        moduleId={m.id}
                        assignments={m.assignments}
                        operators={operators}
                        back={`/sales/projects/${projectId}?tab=produccion`}
                        editable={canAssign && m.status === "active" && m.summary.status !== "done"}
                        compact
                      />
                    </td>
                    <td>
                      {m.summary.current && m.status === "active" ? (
                        <span className="flex flex-col gap-1">
                          <span>{m.summary.current.name}</span>
                          <StageBadge status={m.summary.current.status} />
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className={`text-right ${m.summary.workedHours > m.summary.standardHours ? "font-semibold text-red-700" : ""}`}>
                      {formatHours(m.summary.workedHours)} / {formatHours(m.summary.standardHours)}
                    </td>
                    <td className="w-32"><ProgressBar value={m.summary.progress} /></td>
                    <td>{fmtEstimate(m.summary.estimatedEnd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {canManage && projectOpen && soldLines.length > 0 && (
        <Panel>
          <h2 className="text-lg font-semibold">Lo vendido en este proyecto</h2>
          <p className="text-sm text-[#5c6f85]">
            Elige qué vas a fabricar y toca «Iniciar producción». El tipo se sugiere leyendo la cotización: revísalo antes de confirmar.
          </p>
          <div className="mt-4 space-y-4">
            {soldLines.map((line) => {
              const suggestion = suggestRoute(line.description);
              const remaining = Math.max(0, Math.floor(line.quantity) - line.modules_created);
              return (
                <form key={line.id} action={createModulesAction} className="rounded-xl border border-[#d9dfe6] p-4">
                  <input type="hidden" name="project_id" value={projectId} />
                  <input type="hidden" name="quotation_line_id" value={line.id} />
                  <p className="font-semibold">{line.description}</p>
                  <p className="text-xs text-[#5c6f85]">
                    Vendido: {line.quantity.toLocaleString("es-CL")} · En producción: {line.modules_created}
                    {remaining === 0 && line.modules_created > 0 ? " · ya están todas en producción" : ""}
                  </p>
                  <div className="mt-3 grid gap-3 md:grid-cols-[2fr_110px_auto_auto] md:items-end">
                    <label className="text-sm font-medium">
                      Tipo de fabricación{suggestion.code ? " (sugerido)" : ""}
                      <select name="route_code" required className={inputClass} defaultValue={suggestion.code ?? ""}>
                        <option value="" disabled>
                          Elige el tipo
                        </option>
                        {moduleRoutes.map((r) => (
                          <option key={r.code} value={r.code}>
                            {routeLabel(r)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-sm font-medium">
                      Unidades
                      <input type="number" name="quantity" min={1} max={20} defaultValue={Math.min(20, Math.max(1, remaining))} required className={inputClass} />
                    </label>
                    <label className="flex items-center gap-2 text-sm font-medium md:pb-3">
                      <input type="checkbox" name="has_bathroom" defaultChecked={suggestion.bathroom} className="size-4" /> Con baño
                    </label>
                    <button className="rounded-xl bg-[var(--oasis-primary)] px-4 py-2.5 text-sm font-semibold text-white">Iniciar producción</button>
                  </div>
                </form>
              );
            })}
          </div>
        </Panel>
      )}

      {canManage && projectOpen && (
        <Panel>
          <details open={soldLines.length === 0}>
            <summary className="cursor-pointer text-lg font-semibold">
              {soldLines.length ? "Otro módulo (no está en la cotización)" : "Agregar módulos"}
            </summary>
            <p className="mt-1 text-sm text-[#5c6f85]">Las etapas y tiempos se toman del procedimiento de fabricación según el tipo.</p>
            <form action={createModulesAction} className="mt-4 grid gap-4 md:grid-cols-4 md:items-end">
              <input type="hidden" name="project_id" value={projectId} />
              <label className="text-sm font-medium md:col-span-2">
                Tipo de módulo
                <select name="route_code" required className={inputClass} defaultValue="">
                  <option value="" disabled>
                    Elige el tipo
                  </option>
                  {moduleRoutes.map((r) => (
                    <option key={r.code} value={r.code}>
                      {routeLabel(r)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-medium">
                Cantidad
                <input type="number" name="quantity" min={1} max={20} defaultValue={1} required className={inputClass} />
              </label>
              <label className="flex items-center gap-2 text-sm font-medium md:pb-3">
                <input type="checkbox" name="has_bathroom" className="size-4" /> Con baño interior (+4 días)
              </label>
              <label className="text-sm font-medium md:col-span-3">
                Nombre o uso (opcional)
                <input name="label" maxLength={80} placeholder="Ej.: Oficina, Comedor" className={inputClass} />
              </label>
              <button className="rounded-xl bg-[var(--oasis-primary)] px-4 py-2.5 text-sm font-semibold text-white">Crear módulos</button>
            </form>
            <p className="mt-2 text-xs text-[#5c6f85]">La bodega (tipo D) no lleva baño.</p>
          </details>
        </Panel>
      )}
    </div>
  );
}

function routeLabel(r: Route) {
  const days = r.stages.reduce((s, x) => s + x.standard_days, 0);
  return `${r.name} · ${days.toLocaleString("es-CL")} días (${formatHours(days * HOURS_PER_WORKDAY)})`;
}
