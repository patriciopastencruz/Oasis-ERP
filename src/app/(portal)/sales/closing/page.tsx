import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PageHeader, Panel } from "@/components/ui/page";
import { ConfirmButton } from "@/components/sales/confirm-button";
import { Notice, inputClass } from "@/modules/sales/ui";
import { salesContext } from "@/modules/sales/quotations/application/queries";
import { clp } from "@/modules/sales/projects/domain/project";
import { santiagoToday } from "@/modules/lodging/domain/daily-closing";
import { uiLabel } from "@/lib/ui-labels";
import {
  collectableProjects,
  lastClosedMonth,
  loadMonth,
} from "@/modules/sales/closing/application/queries";
import {
  closeMonthAction,
  createCollectionAction,
  createGeneralExpenseAction,
  reopenMonthAction,
  voidCollectionAction,
  voidGeneralExpenseAction,
} from "@/modules/sales/closing/application/actions";
import {
  canCloseMonth,
  collectionKinds,
  collectionMethods,
  defaultMonth,
  generalExpenseCategories,
  generalExpenseDocuments,
  isMonth,
  marginPct,
  monthLabel,
  shiftMonth,
} from "@/modules/sales/closing/domain/closing";

type Row = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0);
const s = (v: unknown) => (v == null || v === "" ? "—" : String(v));
const day = (v: unknown) => {
  const t = String(v ?? "");
  return /^\d{4}-\d{2}-\d{2}/.test(t) ? `${t.slice(8, 10)}-${t.slice(5, 7)}-${t.slice(0, 4)}` : "—";
};
const label = (map: Record<string, string>, v: unknown) => map[String(v)] ?? s(v);
const TABS = [
  ["resumen", "Resumen"],
  ["gastos", "Gastos generales"],
  ["cobros", "Cobros a clientes"],
] as const;

function Tile({ title, value, hint, tone }: { title: string; value: number; hint?: string; tone?: "good" | "bad" }) {
  return (
    <div className="rounded-xl border border-[#e3e8ee] bg-[#f8fafc] p-3">
      <p className="text-xs font-medium text-[#63778e]">{title}</p>
      <p
        className={`mt-1 text-lg font-semibold ${tone === "good" ? "text-emerald-700" : tone === "bad" ? "text-red-600" : ""}`}
      >
        {clp.format(value)}
      </p>
      {hint && <p className="mt-0.5 text-xs text-[#63778e]">{hint}</p>}
    </div>
  );
}

export default async function ClosingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const q = await searchParams;
  const { ctx, unit, company, supabase } = await salesContext("sales.closing.view");
  const canManage = ctx.permissions.has("sales.closing.manage");
  const canClose = ctx.permissions.has("sales.closing.close");
  const today = santiagoToday();
  const month = isMonth(q.month) ? q.month : defaultMonth(today, await lastClosedMonth(supabase, unit.id));
  const tab = TABS.some(([key]) => key === q.tab) ? q.tab : "resumen";

  const [{ closing, summary, error }, projects] = await Promise.all([
    loadMonth(supabase, unit.id, month),
    canManage ? collectableProjects(supabase, company.id, unit.id) : Promise.resolve([]),
  ]);
  const closed = closing?.status === "closed";
  const ended = canCloseMonth(month, today);
  const t = summary?.totals;
  const margin = t ? marginPct(n(t.result), n(t.sales)) : null;
  const monthStart = `${month}-01`;
  // Fechas del mes elegido, sin pasar de hoy.
  const lastDay = new Date(Date.parse(`${shiftMonth(month, 1)}-01T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const maxDate = lastDay < today ? lastDay : today;
  const defaultDate = month === today.slice(0, 7) ? today : monthStart;
  const hrefFor = (m: string, k = tab) => `/sales/closing?month=${m}${k === "resumen" ? "" : `&tab=${k}`}`;

  return (
    <>
      <PageHeader
        eyebrow="Oasis Modulares"
        title="Cierre mensual"
        description="Cada proyecto entra al resultado del mes en que se entrega, con su venta neta y todo su costo. Lo gastado en proyectos que siguen abiertos queda como obra en curso. Los cobros a clientes se ven aparte, como caja."
      />
      <Notice success={q.success} error={q.error} />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Link href={hrefFor(shiftMonth(month, -1))} className="rounded-full border bg-white p-2" aria-label="Mes anterior">
          <ChevronLeft className="h-4 w-4" />
        </Link>
        <h2 className="text-xl font-semibold">{monthLabel(month)}</h2>
        <Link href={hrefFor(shiftMonth(month, 1))} className="rounded-full border bg-white p-2" aria-label="Mes siguiente">
          <ChevronRight className="h-4 w-4" />
        </Link>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${closed ? "bg-emerald-100 text-emerald-800" : closing ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-700"}`}
        >
          {closed ? "Cerrado" : closing ? "Reabierto" : ended ? "Pendiente de cierre" : "En curso"}
        </span>
      </div>

      <nav className="mb-5 flex flex-wrap gap-2 text-sm">
        {TABS.map(([key, text]) => (
          <Link
            key={key}
            href={hrefFor(month, key)}
            className={`rounded-full border px-3 py-1.5 font-medium ${tab === key ? "border-[var(--oasis-primary)] bg-[var(--oasis-primary)] text-white" : "bg-white hover:border-[var(--oasis-primary)]"}`}
          >
            {text}
          </Link>
        ))}
      </nav>

      {error && <Notice error={error} />}
      {!summary ? null : tab === "resumen" ? (
        <>
          {!ended && (
            <p className="mb-4 rounded-xl bg-sky-50 p-3 text-sm text-sky-900">
              El mes todavía no termina: las cifras se actualizan con cada entrega, gasto y cobro. Se puede cerrar desde el día 1 del mes siguiente.
            </p>
          )}
          {closed && (
            <p className="mb-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">
              Cerrado el {new Date(closing!.closed_at).toLocaleString("es-CL", { timeZone: "America/Santiago" })}
              {closing!.closer ? ` por ${`${closing!.closer.first_name ?? ""} ${closing!.closer.last_name ?? ""}`.trim()}` : ""}. Estas cifras son la foto guardada al cerrar.
              {closing!.notes ? ` Nota: ${closing!.notes}` : ""}
            </p>
          )}
          {closing?.status === "reopened" && (
            <p className="mb-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
              Reabierto: {closing.reopen_reason}. Las cifras están en vivo hasta que se vuelva a cerrar.
            </p>
          )}

          <Panel className="mb-4">
            <h3 className="mb-3 font-semibold">Resultado del mes (montos netos, sin IVA)</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              <Tile title="Venta de proyectos entregados" value={n(t!.sales)} />
              <Tile title="Costo de esos proyectos" value={n(t!.project_costs)} />
              <Tile title="Margen de proyectos" value={n(t!.gross_margin)} tone={n(t!.gross_margin) < 0 ? "bad" : undefined} />
              <Tile title="Gastos generales" value={n(t!.general_expenses)} />
              <Tile
                title="Resultado"
                value={n(t!.result)}
                hint={margin == null ? "Sin venta en el mes" : `${margin}% de la venta`}
                tone={n(t!.result) < 0 ? "bad" : "good"}
              />
              <Tile title="Obra en curso al cierre" value={n(t!.wip)} hint="Gastado en proyectos abiertos" />
            </div>
            <h3 className="mb-3 mt-5 font-semibold">Caja del mes (con IVA)</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Tile title="Cobros a clientes" value={n(t!.collections)} />
              <Tile title="Pagos (proyectos y generales)" value={n(t!.payments)} />
              <Tile title="Flujo neto" value={n(t!.net_cash)} tone={n(t!.net_cash) < 0 ? "bad" : "good"} />
              <Tile title="Por cobrar de proyectos entregados" value={n(t!.receivable)} />
            </div>
          </Panel>

          <Panel className="mb-4 overflow-x-auto">
            <h3 className="mb-2 font-semibold">Proyectos entregados en el mes</h3>
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase text-[#63778e]">
                  <th className="p-2">Código</th><th>Proyecto</th><th>Cliente</th><th>Entrega</th>
                  <th className="text-right">Venta neta</th><th className="text-right">Costo</th><th className="text-right">Margen</th>
                  <th className="text-right">Cobrado / total</th><th />
                </tr>
              </thead>
              <tbody>
                {(summary.delivered as Row[]).map((r) => (
                  <tr key={String(r.project_id)} className="border-b">
                    <td className="p-2 font-mono text-xs">{s(r.project_number)}</td>
                    <td className="font-semibold">
                      {s(r.name)}
                      {r.adjustment ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">Ajuste de un mes ya cerrado</span> : null}
                    </td>
                    <td>{s(r.client_company)}</td>
                    <td>{day(r.date)}</td>
                    <td className="text-right">{clp.format(n(r.income))}</td>
                    <td className="text-right">{clp.format(n(r.cost))}</td>
                    <td className={`text-right font-semibold ${n(r.income) - n(r.cost) < 0 ? "text-red-600" : "text-emerald-700"}`}>
                      {clp.format(n(r.income) - n(r.cost))}
                    </td>
                    <td className="text-right">{clp.format(n(r.collected))} / {clp.format(n(r.total_with_iva))}</td>
                    <td className="pl-2"><Link className="text-[var(--oasis-primary)] underline" href={`/sales/projects/${String(r.project_id)}`}>Ver</Link></td>
                  </tr>
                ))}
                {!summary.delivered.length && (
                  <tr><td colSpan={9} className="p-4 text-center text-[#63778e]">Ningún proyecto se entregó este mes. Un proyecto se entrega al finalizarlo con su fecha real de término.</td></tr>
                )}
              </tbody>
            </table>
          </Panel>

          {summary.cancelled.length > 0 && (
            <Panel className="mb-4 overflow-x-auto">
              <h3 className="mb-2 font-semibold">Proyectos cancelados en el mes</h3>
              <p className="mb-2 text-xs text-[#63778e]">Lo gastado en un proyecto cancelado es pérdida del mes en que se cancela.</p>
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-[#63778e]">
                    <th className="p-2">Código</th><th>Proyecto</th><th>Cliente</th><th>Cancelación</th><th>Motivo</th><th className="text-right">Costo</th>
                  </tr>
                </thead>
                <tbody>
                  {(summary.cancelled as Row[]).map((r) => (
                    <tr key={String(r.project_id)} className="border-b">
                      <td className="p-2 font-mono text-xs">{s(r.project_number)}</td>
                      <td className="font-semibold">{s(r.name)}</td>
                      <td>{s(r.client_company)}</td>
                      <td>{day(r.date)}</td>
                      <td>{s(r.cancellation_reason)}</td>
                      <td className="text-right text-red-600">{clp.format(n(r.cost))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}

          <Panel className="mb-4 overflow-x-auto">
            <h3 className="mb-2 font-semibold">Obra en curso al cierre del mes</h3>
            <p className="mb-2 text-xs text-[#63778e]">Proyectos abiertos al último día del mes. Su costo se reconoce cuando se entreguen.</p>
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase text-[#63778e]">
                  <th className="p-2">Código</th><th>Proyecto</th><th>Cliente</th><th>Estado</th><th>Inicio</th><th>Término estimado</th>
                  <th className="text-right">Venta neta pactada</th><th className="text-right">Gastado a la fecha</th><th className="text-right">Cobrado</th>
                </tr>
              </thead>
              <tbody>
                {(summary.wip as Row[]).map((r) => (
                  <tr key={String(r.project_id)} className="border-b">
                    <td className="p-2 font-mono text-xs">{s(r.project_number)}</td>
                    <td className="font-semibold"><Link className="hover:underline" href={`/sales/projects/${String(r.project_id)}`}>{s(r.name)}</Link></td>
                    <td>{s(r.client_company)}</td>
                    <td>
                      {r.delivered_on
                        ? `Entregado el ${day(r.delivered_on)}`
                        : r.cancelled_on
                          ? `Cancelado el ${day(r.cancelled_on)}`
                          : uiLabel(r.status)}
                    </td>
                    <td>{day(r.start_date)}</td>
                    <td>{day(r.estimated_end_date)}</td>
                    <td className="text-right">{clp.format(n(r.net_income))}</td>
                    <td className="text-right">{clp.format(n(r.cost))}</td>
                    <td className="text-right">{clp.format(n(r.collected))}</td>
                  </tr>
                ))}
                {!summary.wip.length && (
                  <tr><td colSpan={9} className="p-4 text-center text-[#63778e]">No había proyectos abiertos.</td></tr>
                )}
              </tbody>
            </table>
          </Panel>

          {summary.general_by_category.length > 0 && (
            <Panel className="mb-4">
              <h3 className="mb-2 font-semibold">Gastos generales por tipo</h3>
              <ul className="divide-y text-sm">
                {summary.general_by_category.map((g) => (
                  <li key={g.category} className="flex justify-between py-1.5">
                    <span>{label(generalExpenseCategories, g.category)} <span className="text-xs text-[#63778e]">({g.lines})</span></span>
                    <span className="font-medium">{clp.format(n(g.amount))}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          {canClose && ended && !closed && (
            <Panel>
              <h3 className="mb-2 font-semibold">Cerrar {monthLabel(month).toLowerCase()}</h3>
              <p className="mb-3 text-sm text-[#5c6f85]">
                Antes de cerrar, finaliza los proyectos entregados en el mes con su fecha real de término y registra sus gastos, los gastos generales y los cobros. Al cerrar se guarda una foto de estas cifras y el mes ya no acepta gastos generales ni cobros.
              </p>
              <form action={closeMonthAction} className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="month" value={month} />
                <label className="min-w-64 flex-1 text-sm">
                  Nota (opcional)
                  <input name="notes" maxLength={300} className={inputClass} />
                </label>
                <ConfirmButton
                  message={`¿Cerrar ${monthLabel(month).toLowerCase()}? Se guardará el resultado de ${clp.format(n(t!.result))}.`}
                  className="rounded-xl bg-[var(--oasis-primary)] px-4 py-2.5 text-sm font-semibold text-white"
                >
                  Cerrar mes
                </ConfirmButton>
              </form>
            </Panel>
          )}
          {canClose && closed && (
            <Panel>
              <h3 className="mb-2 font-semibold">Reabrir el mes</h3>
              <p className="mb-3 text-sm text-[#5c6f85]">
                Reabre solo para corregir. Las cifras vuelven a calcularse en vivo hasta que lo cierres de nuevo; la foto anterior queda en la auditoría.
              </p>
              <form action={reopenMonthAction} className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="month" value={month} />
                <label className="min-w-64 flex-1 text-sm">
                  Motivo
                  <input name="reason" required maxLength={300} className={inputClass} />
                </label>
                <ConfirmButton message="¿Reabrir este mes?" className="rounded-xl border border-amber-400 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900">
                  Reabrir
                </ConfirmButton>
              </form>
            </Panel>
          )}
        </>
      ) : tab === "gastos" ? (
        <>
          {canManage && !closed && (
            <Panel className="mb-4">
              <h3 className="mb-1 font-semibold">Registrar gasto general</h3>
              <p className="mb-3 text-xs text-[#63778e]">
                Solo lo que no es de un proyecto (sueldos fijos, arriendo, vehículos...). Los gastos de un proyecto se ingresan en el proyecto. En factura ingresa el neto: el IVA lo calcula el sistema.
              </p>
              <form action={createGeneralExpenseAction} className="grid gap-3 md:grid-cols-4">
                <input type="hidden" name="month" value={month} />
                <label className="text-sm">Fecha<input type="date" name="expense_date" required defaultValue={defaultDate} min={monthStart} max={maxDate} className={inputClass} /></label>
                <label className="text-sm">Tipo
                  <select name="category" required className={inputClass}>
                    {Object.entries(generalExpenseCategories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label className="text-sm md:col-span-2">Descripción<input name="description" required maxLength={200} className={inputClass} /></label>
                <label className="text-sm">Proveedor<input name="supplier_name" maxLength={120} className={inputClass} /></label>
                <label className="text-sm">Documento
                  <select name="document_type" defaultValue="factura" className={inputClass}>
                    {Object.entries(generalExpenseDocuments).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label className="text-sm">N° documento<input name="document_number" maxLength={40} className={inputClass} /></label>
                <label className="text-sm">Monto (neto si es factura)<input name="net_amount" required inputMode="numeric" placeholder="Ej.: 450.000" className={inputClass} /></label>
                <label className="text-sm">Medio de pago<input name="payment_method" maxLength={40} placeholder="Transferencia, débito..." className={inputClass} /></label>
                <div className="flex items-end">
                  <button className="rounded-xl bg-[var(--oasis-primary)] px-4 py-2.5 text-sm font-semibold text-white">Registrar gasto</button>
                </div>
              </form>
            </Panel>
          )}
          <Panel className="overflow-x-auto">
            <h3 className="mb-2 font-semibold">Gastos generales de {monthLabel(month).toLowerCase()}</h3>
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase text-[#63778e]">
                  <th className="p-2">Fecha</th><th>Tipo</th><th>Descripción</th><th>Proveedor</th><th>Documento</th>
                  <th className="text-right">Neto</th><th className="text-right">IVA</th><th className="text-right">Total</th><th />
                </tr>
              </thead>
              <tbody>
                {(summary.general_expenses as Row[]).map((r) => (
                  <tr key={String(r.id)} className="border-b align-top">
                    <td className="p-2">{day(r.expense_date)}</td>
                    <td>{label(generalExpenseCategories, r.category)}</td>
                    <td>{s(r.description)}</td>
                    <td>{s(r.supplier_name)}</td>
                    <td>{label(generalExpenseDocuments, r.document_type)}{r.document_number ? ` ${String(r.document_number)}` : ""}</td>
                    <td className="text-right">{clp.format(n(r.net_amount))}</td>
                    <td className="text-right">{clp.format(n(r.iva_amount))}</td>
                    <td className="text-right">{clp.format(n(r.total_amount))}</td>
                    <td className="pl-2">
                      {canManage && !closed && (
                        <form action={voidGeneralExpenseAction} className="flex gap-1">
                          <input type="hidden" name="month" value={month} />
                          <input type="hidden" name="expense_id" value={String(r.id)} />
                          <input name="reason" required placeholder="Motivo" className="w-28 rounded-md border px-2 py-1 text-xs" />
                          <ConfirmButton message="¿Anular este gasto?" className="rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">Anular</ConfirmButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
                {!summary.general_expenses.length && (
                  <tr><td colSpan={9} className="p-4 text-center text-[#63778e]">Sin gastos generales en el mes.</td></tr>
                )}
              </tbody>
            </table>
          </Panel>
        </>
      ) : (
        <>
          {canManage && !closed && (
            <Panel className="mb-4">
              <h3 className="mb-1 font-semibold">Registrar cobro</h3>
              <p className="mb-3 text-xs text-[#63778e]">Lo que paga el cliente, con IVA. Es caja: no cambia el resultado del mes.</p>
              <form action={createCollectionAction} className="grid gap-3 md:grid-cols-4">
                <input type="hidden" name="month" value={month} />
                <label className="text-sm md:col-span-2">Proyecto
                  <select name="project_id" required defaultValue="" className={inputClass}>
                    <option value="" disabled>Elige el proyecto…</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>{`${p.project_number ?? "Sin código"} · ${p.name} · ${p.client_company}`}</option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">Fecha<input type="date" name="collection_date" required defaultValue={defaultDate} min={monthStart} max={maxDate} className={inputClass} /></label>
                <label className="text-sm">Tipo
                  <select name="kind" className={inputClass}>
                    {Object.entries(collectionKinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label className="text-sm">Monto (con IVA)<input name="amount" required inputMode="numeric" placeholder="Ej.: 1.190.000" className={inputClass} /></label>
                <label className="text-sm">Medio de pago
                  <select name="payment_method" className={inputClass}>
                    {Object.entries(collectionMethods).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label className="text-sm">N° factura o comprobante<input name="document_number" maxLength={40} className={inputClass} /></label>
                <div className="flex items-end">
                  <button className="rounded-xl bg-[var(--oasis-primary)] px-4 py-2.5 text-sm font-semibold text-white">Registrar cobro</button>
                </div>
              </form>
            </Panel>
          )}
          <Panel className="overflow-x-auto">
            <h3 className="mb-2 font-semibold">Cobros de {monthLabel(month).toLowerCase()}</h3>
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase text-[#63778e]">
                  <th className="p-2">Fecha</th><th>Proyecto</th><th>Cliente</th><th>Tipo</th><th>Medio</th><th>Documento</th>
                  <th className="text-right">Monto</th><th />
                </tr>
              </thead>
              <tbody>
                {(summary.collections as Row[]).map((r) => (
                  <tr key={String(r.id)} className="border-b align-top">
                    <td className="p-2">{day(r.collection_date)}</td>
                    <td>{s(r.project_number)} · {s(r.project_name)}</td>
                    <td>{s(r.client_company)}</td>
                    <td>{label(collectionKinds, r.kind)}</td>
                    <td>{label(collectionMethods, r.payment_method)}</td>
                    <td>{s(r.document_number)}</td>
                    <td className="text-right">{clp.format(n(r.amount))}</td>
                    <td className="pl-2">
                      {canManage && !closed && (
                        <form action={voidCollectionAction} className="flex gap-1">
                          <input type="hidden" name="month" value={month} />
                          <input type="hidden" name="collection_id" value={String(r.id)} />
                          <input name="reason" required placeholder="Motivo" className="w-28 rounded-md border px-2 py-1 text-xs" />
                          <ConfirmButton message="¿Anular este cobro?" className="rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">Anular</ConfirmButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
                {!summary.collections.length && (
                  <tr><td colSpan={8} className="p-4 text-center text-[#63778e]">Sin cobros en el mes.</td></tr>
                )}
              </tbody>
            </table>
          </Panel>
        </>
      )}
    </>
  );
}
