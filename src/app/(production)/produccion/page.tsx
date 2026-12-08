import Link from "next/link";
import { QrCode } from "lucide-react";
import { card, Flash, fmtEstimate, ModuleBadge, ProgressBar, StageBadge } from "@/components/production/production-ui";
import { loadActiveModules, productionContext } from "@/modules/production/application/queries";
import { formatHours } from "@/modules/production/domain/working-time";

export const dynamic = "force-dynamic";

export default async function ProductionHome({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const { ctx, unit, supabase, canView, canApprove } = await productionContext();
  const modules = await loadActiveModules(supabase, unit.id);
  const inProduction = modules.filter((m) => m.summary.status === "in_progress");
  const notStarted = modules.filter((m) => m.summary.status === "not_started");
  const seeAll = canView || canApprove;
  // El operador ve en lo que está trabajando; el encargado y gerencia ven toda la planta.
  const mine = inProduction.filter((m) =>
    m.summary.current?.events.some((e) => !e.voided_at && e.actor_id === ctx.user.id),
  );
  const list = seeAll ? inProduction : mine;
  const count = (status: string) => inProduction.filter((m) => m.summary.current?.status === status).length;

  return (
    <div className="space-y-4">
      <Flash success={q.success} error={q.error} />
      <section className={`${card} flex items-center gap-4`}>
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#e8f0fa] text-[#0b4f9c]">
          <QrCode size={26} />
        </span>
        <p className="text-sm leading-6">
          Para iniciar o terminar tu etapa, <b>escanea el QR pegado en el módulo</b> con la cámara del teléfono. Colación y descansos no se marcan:
          el sistema cuenta solo la jornada (lun–vie, 9:00–19:00).
        </p>
      </section>

      {seeAll && (
        <section className="grid grid-cols-3 gap-3 text-center">
          {[
            ["En curso", count("in_progress") + count("observed") + count("pending"), "text-blue-800"],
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

      <section>
        <h2 className="mb-2 font-bold">{seeAll ? "Módulos en producción" : "Mis módulos en curso"}</h2>
        {list.length === 0 && <p className={`${card} text-sm text-[#5c6f85]`}>No hay módulos en producción.</p>}
        <div className="space-y-3">
          {list.map((m) => {
            const s = m.summary.current;
            const late = s && s.workedHours > s.standardHours;
            return (
              <Link key={m.id} href={seeAll ? `/produccion/modulos/${m.id}` : `/produccion/m/${m.qr_token}`} className={`${card} block`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-xs text-[#5c6f85]">{m.project_name}</p>
                    <p className="font-bold">{m.code}{m.label ? ` · ${m.label}` : ""}</p>
                  </div>
                  {s && <StageBadge status={s.status} />}
                </div>
                {s && (
                  <p className="mt-1 text-sm">
                    {s.name} · <span className={late ? "font-semibold text-red-700" : ""}>{formatHours(s.workedHours)}</span> de {formatHours(s.standardHours)}
                  </p>
                )}
                <div className="mt-2 flex items-center gap-3">
                  <ProgressBar value={m.summary.progress} />
                  <span className="shrink-0 text-xs text-[#5c6f85]">Término est. {fmtEstimate(m.summary.estimatedEnd)}</span>
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {seeAll && notStarted.length > 0 && (
        <section>
          <h2 className="mb-2 font-bold">Por iniciar</h2>
          <div className="space-y-2">
            {notStarted.map((m) => (
              <Link key={m.id} href={`/produccion/modulos/${m.id}`} className={`${card} flex items-center justify-between gap-3`}>
                <span className="min-w-0">
                  <span className="block truncate text-xs text-[#5c6f85]">{m.project_name}</span>
                  <span className="font-semibold">{m.code}</span> <span className="text-sm text-[#5c6f85]">{m.route_name}</span>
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
