import { card, field, Flash } from "@/components/production/production-ui";
import { setHolidayAction } from "@/modules/production/application/actions";
import { loadHolidays, loadRoutes, PRODUCTION_MANAGE, productionContext } from "@/modules/production/application/queries";
import { formatHours, HOURS_PER_WORKDAY } from "@/modules/production/domain/working-time";

export const dynamic = "force-dynamic";

export default async function ProductionConfigPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const { unit, supabase } = await productionContext(PRODUCTION_MANAGE);
  const [routes, holidays] = await Promise.all([loadRoutes(supabase, unit.id), loadHolidays(supabase, unit.id)]);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-4">
      <Flash success={q.success} error={q.error} />
      <section className={card}>
        <h1 className="text-xl font-bold">Jornada</h1>
        <p className="mt-1 text-sm leading-6">
          Lunes a viernes de 9:00 a 19:00, menos 1,5 h de colación (se descuenta los días en que el trabajo cruzó completo el tramo 13:00–14:00).
          Un día del procedimiento = {HOURS_PER_WORKDAY.toLocaleString("es-CL")} h efectivas. Sábados, domingos, feriados y horas fuera de la jornada no cuentan.
        </p>
      </section>

      <section className={card}>
        <h2 className="text-lg font-bold">Tipos de módulo y tiempos estándar</h2>
        <p className="text-xs text-[#5c6f85]">Según el procedimiento de fabricación. Para cambiarlos, pídelo a administración del sistema.</p>
        <div className="mt-3 space-y-4">
          {routes.map((r) => {
            const days = r.stages.reduce((s, x) => s + x.standard_days, 0);
            return (
              <div key={r.id}>
                <p className="font-semibold">
                  {r.name} · {days.toLocaleString("es-CL")} días ({formatHours(days * HOURS_PER_WORKDAY)})
                </p>
                <ol className="mt-1 list-decimal pl-5 text-sm text-[#3d4d60]">
                  {r.stages.map((s) => (
                    <li key={s.position}>
                      {s.name} — {s.standard_days.toLocaleString("es-CL")} día{s.standard_days === 1 ? "" : "s"}
                    </li>
                  ))}
                </ol>
              </div>
            );
          })}
        </div>
      </section>

      <section className={card}>
        <h2 className="text-lg font-bold">Feriados</h2>
        <p className="text-xs text-[#5c6f85]">Solo importan los que caen de lunes a viernes. Revisa la lista cada año.</p>
        <form action={setHolidayAction} className="mt-3 grid gap-2 sm:grid-cols-[160px_1fr_auto] sm:items-end">
          <label className="text-sm font-medium">
            Fecha
            <input type="date" name="holiday" required className={field} />
          </label>
          <label className="text-sm font-medium">
            Nombre
            <input name="name" required minLength={2} maxLength={120} className={field} />
          </label>
          <button className="rounded-xl bg-[#0b4f9c] px-4 py-2.5 font-bold text-white">Agregar</button>
        </form>
        <ul className="mt-3 divide-y text-sm">
          {holidays.map((h) => (
            <li key={h.holiday} className={`flex items-center justify-between gap-3 py-2 ${h.holiday < today ? "text-[#8a97a6]" : ""}`}>
              <span>
                {new Date(`${h.holiday}T12:00:00Z`).toLocaleDateString("es-CL", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" })} · {h.name}
              </span>
              <form action={setHolidayAction}>
                <input type="hidden" name="holiday" value={h.holiday} />
                <input type="hidden" name="remove" value="1" />
                <button className="text-xs font-semibold text-red-700">Quitar</button>
              </form>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
