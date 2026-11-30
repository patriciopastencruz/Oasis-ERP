import { loadSharedReceiptTotals, receiptHashes } from "@/modules/lodging/application/receipt-share";
import Link from "next/link";
import { after } from "next/server";
import {
  AlertTriangle,
  BedDouble,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  FileSpreadsheet,
  ReceiptText,
} from "lucide-react";
import { LodgingReportTabs } from "@/components/lodging/report-tabs";
import { ReceiptReviewRefresh } from "@/components/lodging/receipt-review-refresh";
import { PageHeader, Panel } from "@/components/ui/page";
import { ScrollX } from "@/components/ui/scroll-x";
import { ReceiptReviewForm } from "@/components/lodging/receipt-review-form";
import { REVIEW_OUTCOME_LABELS, needsManualReview, type ManualReviewState } from "@/modules/lodging/domain/receipt-manual-review";
import { describeDuplicate, groupDuplicatesByReservation } from "@/modules/lodging/domain/receipt-duplicates";
import { uiLabel } from "@/lib/ui-labels";
import {
  clp,
  formatDate,
  lodgingContext,
} from "@/modules/lodging/application/queries";
import type { PriceAuditStatus } from "@/modules/lodging/domain/reservation-price-audit";
import {
  HISTORY_RESERVATION_SELECT,
  auditLabels,
  mapHistoryReservations,
  originLabels,
  parseHistoryMonth,
  receiptReviewLabels,
  shiftMonth,
} from "@/modules/lodging/domain/history-report";
import { backfillReceiptTimes, reviewPendingPaymentReceipts } from "@/modules/lodging/application/receipt-ai-review";
import {
  type ReceiptPaymentRow,
  type ReservationReceiptStatus,
} from "@/modules/lodging/domain/receipt-ai-review";

export const maxDuration = 60;

const auditStyles: Record<PriceAuditStatus, string> = {
  ok: "bg-emerald-50 text-emerald-700",
  missing_price: "bg-red-50 text-red-700",
  missing_rate: "bg-amber-50 text-amber-800",
  mismatch: "bg-red-50 text-red-700",
};

const receiptReviewStyles: Record<ReservationReceiptStatus, string> = {
  missing: "bg-slate-100 text-slate-700",
  pending: "bg-amber-50 text-amber-800",
  matched: "bg-emerald-50 text-emerald-700",
  mismatch: "bg-red-50 text-red-700",
  unreadable: "bg-amber-50 text-amber-800",
  error: "bg-red-50 text-red-700",
};

function monthLabel(month: string) {
  const label = new Intl.DateTimeFormat("es-CL", {
    timeZone: "America/Santiago",
    month: "long",
    year: "numeric",
  }).format(new Date(`${month}-15T12:00:00Z`));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export default async function ReservationHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; review?: string; receipts?: string; success?: string; error?: string }>;
}) {
  const q = await searchParams;
  const { ctx, unit, supabase } = await lodgingContext(
    "lodging.reservations.view",
  );
  const month = parseHistoryMonth(q.month);
  const reviewOnly = q.review === "issues";
  // La revisión con IA de comprobantes es de control: solo la ven quienes
  // acceden a los reportes de cierre, no la recepción.
  const canReview = ctx.permissions.has("lodging.receipts.review");
  const canSeeAi = ctx.permissions.has("lodging.closings.reports") || canReview;
  const receiptsFilter = canSeeAi && (q.receipts === "review" || q.receipts === "open" || q.receipts === "duplicates") ? q.receipts : null;
  const monthStart = `${month}-01`;
  const nextMonth = shiftMonth(month, 1);

  const loadReservations = () =>
    supabase
      .from("lodging_reservations")
      .select(HISTORY_RESERVATION_SELECT)
      .eq("business_unit_id", unit.id)
      .gte("check_in", monthStart)
      .lt("check_in", `${nextMonth}-01`)
      .order("check_in", { ascending: false });
  let result = await loadReservations();
  // PGRST003 es un agotamiento transitorio del pool de conexiones. Un segundo
  // intento evita convertir ese evento puntual en una pantalla de error.
  if (result.error?.code === "PGRST003") result = await loadReservations();
  const { data, error } = result;

  if (error) {
    console.error("No fue posible cargar el historial de reservas", {
      code: error.code,
      unit: unit.code,
      month,
    });
    return (
      <>
        <LodgingReportTabs active="history" permissions={ctx.permissions} />
        <PageHeader
          eyebrow={unit.name}
          title="Historial de reservas"
          description="Audita tarifas y totales registrados para detectar reservas sin precio o diferencias de cobro."
        />
        <Panel className="mt-4 border-amber-200 bg-amber-50 text-center">
          <h2 className="font-semibold text-amber-900">
            No pudimos consultar el historial en este momento
          </h2>
          <p className="mt-1 text-sm text-amber-800">
            La conexión con la base de datos no respondió. Puedes volver a
            intentarlo sin perder información.
          </p>
          <Link
            href={`/lodging/reports/history?month=${month}${reviewOnly ? "&review=issues" : ""}`}
            className="mt-4 inline-flex rounded-xl bg-[#0b4f9c] px-4 py-2 text-sm font-semibold text-white"
          >
            Intentar nuevamente
          </Link>
        </Panel>
      </>
    );
  }

  // Comprobantes que repiten número de operación o archivo con otro pago (solo para quien revisa comprobantes).
  const duplicateRows = canSeeAi
    ? await supabase.rpc("lodging_receipt_duplicates", { target_unit: unit.id, from_date: monthStart, to_date: `${nextMonth}-01` })
    : null;
  if (duplicateRows?.error)
    console.error("No fue posible buscar comprobantes repetidos", { code: duplicateRows.error.code, unit: unit.code, month });
  const duplicatesByReservation = groupDuplicatesByReservation(duplicateRows?.data);
  const sharedTotals = await loadSharedReceiptTotals(supabase, unit.id, receiptHashes(data ?? []));
  const reservations = mapHistoryReservations(data ?? [], sharedTotals).map((reservation) => {
    const duplicates = duplicatesByReservation.get(reservation.id) ?? [];
    return {
      ...reservation,
      duplicates,
      needsManualReview: needsManualReview(reservation.receiptReview.status, reservation.manualReview, duplicates.length > 0),
    };
  });

  // La revisión con IA corre sola: los comprobantes del mes que aún no
  // tienen resultado se leen en segundo plano al abrir el informe y la
  // página se actualiza hasta mostrarlos.
  const pendingReceiptIds = (data ?? []).flatMap((reservation) =>
    (
      (reservation.lodging_reservation_payments ?? []) as ReceiptPaymentRow[]
    )
      .filter((payment) => payment.status !== "voided")
      .flatMap((payment) =>
        (Array.isArray(payment.lodging_payment_receipts)
          ? payment.lodging_payment_receipts
          : payment.lodging_payment_receipts
            ? [payment.lodging_payment_receipts]
            : []
        )
          .filter(
            (receipt) =>
              !receipt.deleted_at &&
              ["pending", "error"].includes(receipt.ai_review_status),
          )
          .map((receipt) => receipt.id),
      ),
  );
  if (canSeeAi && pendingReceiptIds.length)
    after(() =>
      reviewPendingPaymentReceipts({
        receiptIds: pendingReceiptIds,
        limit: 30,
        concurrency: 5,
      }),
    );
  // Completa en segundo plano la hora de los comprobantes de todos los hostales leídos antes de guardar ese dato (se detiene sola al terminar).
  if (canSeeAi) after(() => backfillReceiptTimes({ limit: 60, concurrency: 6 }));
  const hasPendingReview =
    canSeeAi &&
    reservations.some(
    (reservation) => reservation.receiptReview.status === "pending",
  );

  const visible = reviewOnly
    ? reservations.filter((reservation) => reservation.auditStatus !== "ok")
    : receiptsFilter === "review"
      ? reservations.filter((reservation) => reservation.needsManualReview)
      : receiptsFilter === "open"
        ? reservations.filter((reservation) => reservation.manualReview.open)
        : receiptsFilter === "duplicates"
          ? reservations.filter((reservation) => reservation.duplicates.length > 0)
          : reservations;
  const duplicateCount = reservations.filter((reservation) => reservation.duplicates.length > 0).length;
  const toReview = reservations.filter((reservation) => reservation.needsManualReview).length;
  const reviewedByHand = reservations.filter((reservation) => reservation.manualReview.state === "reviewed").length;
  const openReviews = reservations.filter((reservation) => reservation.manualReview.open).length;
  const activeReservations = reservations.filter(
    (reservation) => !["cancelled", "conflict"].includes(reservation.status),
  );
  const registeredTotal = activeReservations.reduce(
    (total, reservation) => total + reservation.registeredTotal,
    0,
  );
  const paidTotal = activeReservations.reduce(
    (total, reservation) => total + reservation.paid,
    0,
  );
  const issues = reservations.filter(
    (reservation) => reservation.auditStatus !== "ok",
  );
  const cards = [
    ["Reservas del mes", String(reservations.length), BedDouble],
    ["Total registrado", clp.format(registeredTotal), ReceiptText],
    ["Pagos confirmados", clp.format(paidTotal), CircleDollarSign],
    ["Precios por revisar", String(issues.length), AlertTriangle],
  ] as const;
  const makeHref = (targetMonth: string, issuesOnly = reviewOnly, receipts: string | null = receiptsFilter) =>
    `/lodging/reports/history?month=${targetMonth}${issuesOnly ? "&review=issues" : ""}${receipts ? `&receipts=${receipts}` : ""}`;

  return (
    <>
      <LodgingReportTabs active="history" permissions={ctx.permissions} />
      {hasPendingReview && <ReceiptReviewRefresh />}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <PageHeader
          eyebrow={unit.name}
          title="Historial de reservas"
          description="Audita tarifas y totales registrados para detectar reservas sin precio o diferencias de cobro."
        />
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-white p-2">
          <a
            href={`/api/lodging/history.xlsx?month=${month}${reviewOnly ? "&review=issues" : ""}`}
            title="Descargar en Excel"
            aria-label="Descargar en Excel"
            className="grid size-9 place-items-center rounded-lg border border-emerald-600 text-emerald-700 hover:bg-emerald-50"
          >
            <FileSpreadsheet size={18} />
          </a>
          <Link
            href={makeHref(shiftMonth(month, -1))}
            aria-label="Mes anterior"
            className="grid size-9 place-items-center rounded-lg border"
          >
            <ChevronLeft size={17} />
          </Link>
          <form className="flex items-center gap-2">
            <input
              type="month"
              name="month"
              defaultValue={month}
              className="rounded-lg border px-2 py-1.5 text-sm"
            />
            {reviewOnly && <input type="hidden" name="review" value="issues" />}
            <button className="rounded-lg bg-[#0b4f9c] px-3 py-1.5 text-sm font-semibold text-white">
              Ver
            </button>
          </form>
          <Link
            href={makeHref(shiftMonth(month, 1))}
            aria-label="Mes siguiente"
            className="grid size-9 place-items-center rounded-lg border"
          >
            <ChevronRight size={17} />
          </Link>
        </div>
      </div>

      {q.success && <p className="mt-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700">{q.success}</p>}
      {q.error && <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{q.error}</p>}
      <div className="mb-5 mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, value, Icon]) => (
          <div
            key={label}
            className="rounded-2xl border border-[#d9dfe6] bg-white p-4 shadow-[0_10px_30px_rgba(20,57,39,.04)]"
          >
            <span className="grid size-9 place-items-center rounded-lg bg-emerald-50 text-[#0b4f9c]">
              <Icon size={17} />
            </span>
            <b className="mt-3 block text-2xl leading-none text-slate-800">
              {value}
            </b>
            <span className="mt-1.5 block text-xs text-slate-500">{label}</span>
          </div>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <Link
          href={makeHref(month, false, null)}
          className={`rounded-full border px-3 py-1.5 font-medium ${
            !reviewOnly && !receiptsFilter
              ? "border-[#0b4f9c] bg-[#0b4f9c] text-white"
              : "bg-white"
          }`}
        >
          Todas
        </Link>
        <Link
          href={makeHref(month, true, null)}
          className={`rounded-full border px-3 py-1.5 font-medium ${
            reviewOnly
              ? "border-red-600 bg-red-600 text-white"
              : "bg-white hover:border-red-400"
          }`}
        >
          Solo precios por revisar
        </Link>
        {canSeeAi && (
          <>
            <Link
              href={makeHref(month, false, "review")}
              className={`rounded-full border px-3 py-1.5 font-medium ${
                receiptsFilter === "review"
                  ? "border-red-600 bg-red-600 text-white"
                  : "bg-white hover:border-red-400"
              }`}
            >
              Comprobantes por revisar · {toReview}
            </Link>
            <Link
              href={makeHref(month, false, "open")}
              className={`rounded-full border px-3 py-1.5 font-medium ${
                receiptsFilter === "open"
                  ? "border-amber-600 bg-amber-600 text-white"
                  : "bg-white hover:border-amber-400"
              }`}
            >
              Revisadas con pendiente · {openReviews}
            </Link>
            <Link
              href={makeHref(month, false, "duplicates")}
              className={`rounded-full border px-3 py-1.5 font-medium ${
                receiptsFilter === "duplicates"
                  ? "border-red-700 bg-red-700 text-white"
                  : "bg-white hover:border-red-400"
              }`}
            >
              Posibles duplicados · {duplicateCount}
            </Link>
          </>
        )}
        <span className="ml-auto text-sm font-semibold text-slate-700">
          {monthLabel(month)} · {visible.length} registros
          {canSeeAi && ` · ${reviewedByHand} revisadas a mano`}
        </span>
      </div>

      <Panel>
        <div>
          <h2 className="font-semibold">Detalle de precios y cobros</h2>
          <p className="mt-1 text-xs text-slate-500">
            Total calculado = noches × tarifa − descuento + recargo. Las
            reservas anuladas permanecen visibles, pero no suman en los
            indicadores monetarios.
          </p>
        </div>

        {visible.length ? (
          <ScrollX className="mt-4">
            <table className="w-full min-w-[1850px] text-left text-sm">
              <thead className="border-y bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Control</th>
                  <th className="px-3 py-2">Huésped</th>
                  <th className="px-3 py-2">Reserva</th>
                  <th className="px-3 py-2">Estadía</th>
                  <th className="px-3 py-2 text-right">Tarifa/noche</th>
                  <th className="px-3 py-2 text-right">Ajustes</th>
                  <th className="px-3 py-2 text-right">Calculado</th>
                  <th className="px-3 py-2 text-right">Registrado</th>
                  <th className="px-3 py-2 text-right">Pagado</th>
                  <th className="px-3 py-2">Comprobante</th>
                  {canSeeAi && <th className="px-3 py-2">Revisión IA</th>}
                  {canSeeAi && <th className="px-3 py-2">Revisión manual</th>}
                  <th className="px-3 py-2 text-right">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {visible.map((reservation) => (
                  <tr key={reservation.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-3 align-top">
                      <span
                        className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${auditStyles[reservation.auditStatus]}`}
                      >
                        {auditLabels[reservation.auditStatus]}
                      </span>
                      {reservation.difference !== null &&
                        Math.abs(reservation.difference) > 0.5 && (
                          <span className="mt-1 block text-xs font-semibold text-red-600">
                            {reservation.difference > 0
                              ? `${clp.format(reservation.difference)} de más`
                              : `${clp.format(Math.abs(reservation.difference))} de menos`}
                          </span>
                        )}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <b className="block text-slate-800">
                        {reservation.guest?.full_name ?? "Sin identificar"}
                      </b>
                      <span className="block text-xs text-slate-500">
                        {reservation.guest?.phone || "Sin teléfono"}
                      </span>
                      {reservation.company_name && (
                        <span className="block text-xs text-slate-400">
                          {reservation.company_name}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 align-top">
                      <b className="block">{reservation.room?.name ?? "—"}</b>
                      <span className="block text-xs text-slate-500">
                        {originLabels[reservation.origin] ?? reservation.origin}
                        {" · "}
                        {uiLabel(reservation.status)}
                      </span>
                      <span className="block text-xs text-slate-400">
                        {reservation.guest_count} personas
                      </span>
                      <span className="block text-xs text-slate-400">
                        Registrada {formatDate(reservation.created_at)}
                      </span>
                      {!reservation.information_complete && (
                        <span className="block text-xs font-medium text-amber-700">
                          Información pendiente
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 align-top">
                      <span className="block">
                        {formatDate(reservation.check_in)}
                      </span>
                      <span className="block text-slate-500">
                        al {formatDate(reservation.check_out)}
                      </span>
                      <span className="block text-xs text-slate-400">
                        {reservation.nights}{" "}
                        {reservation.nights === 1 ? "noche" : "noches"}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right align-top tabular-nums">
                      {clp.format(Number(reservation.nightly_rate))}
                    </td>
                    <td className="px-3 py-3 text-right align-top text-xs tabular-nums">
                      <span className="block text-red-600">
                        − {clp.format(Number(reservation.discount))}
                      </span>
                      <span className="block text-emerald-700">
                        + {clp.format(Number(reservation.surcharge))}
                      </span>
                      {Number(reservation.commission) > 0 && (
                        <span className="block text-slate-500">
                          Comisión: {clp.format(Number(reservation.commission))}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right align-top font-medium tabular-nums">
                      {reservation.expectedTotal === null
                        ? "No calculable"
                        : clp.format(reservation.expectedTotal)}
                    </td>
                    <td className="px-3 py-3 text-right align-top font-bold tabular-nums">
                      {clp.format(reservation.registeredTotal)}
                    </td>
                    <td className="px-3 py-3 text-right align-top tabular-nums text-emerald-700">
                      {clp.format(reservation.paid)}
                    </td>
                    <td className="px-3 py-3 align-top">
                      {reservation.receiptReview.receiptCount > 0 ? (
                        <span className="font-semibold text-emerald-700">
                          Sí · {reservation.receiptReview.receiptCount}{" "}
                          {reservation.receiptReview.receiptCount === 1
                            ? "archivo"
                            : "archivos"}
                        </span>
                      ) : (
                        <span className="font-semibold text-red-600">
                          No subido
                        </span>
                      )}
                    </td>
                    {canSeeAi && (
                      <td className="px-3 py-3 align-top">
                        <span
                          className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${receiptReviewStyles[reservation.receiptReview.status]}`}
                        >
                          {receiptReviewLabels[reservation.receiptReview.status]}
                        </span>
                        {reservation.receiptReview.issue &&
                          ["matched", "mismatch"].includes(
                            reservation.receiptReview.status,
                          ) && (
                            <span
                              className={`mt-1 block text-xs ${reservation.receiptReview.status === "mismatch" ? "text-red-600" : "text-slate-500"}`}
                            >
                              {reservation.receiptReview.issue.receiptCount > 1 &&
                                `Suma de ${reservation.receiptReview.issue.receiptCount} comprobantes · `}
                              {reservation.receiptReview.issue.sharedTotal !== null &&
                                `Comprobante compartido: los pagos que lo usan suman ${clp.format(reservation.receiptReview.issue.sharedTotal)} · `}
                              Pago{" "}
                              {clp.format(
                                reservation.receiptReview.issue.paymentAmount,
                              )}{" "}
                              · IA{" "}
                              {reservation.receiptReview.issue
                                .detectedAmount === null
                                ? "sin monto"
                                : clp.format(
                                    reservation.receiptReview.issue
                                      .detectedAmount,
                                  )}
                            </span>
                          )}
                        {reservation.duplicates.map((duplicate) => (
                          <div key={duplicate.kind} className="mt-2 max-w-[260px] rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">
                            <b className="block">Posible comprobante repetido</b>
                            <span className="block">{describeDuplicate(duplicate)}.</span>
                            <span className="block text-red-700/80">
                              Pagos que lo usan: {clp.format(duplicate.groupTotal)}
                              {duplicate.receiptAmount !== null ? ` · el comprobante cubre ${clp.format(duplicate.receiptAmount)}` : " · no se leyó el monto del comprobante"}
                            </span>
                            {duplicate.matches.slice(0, 3).map((m) => (
                              <Link key={m.payment_id} href={`/lodging/reservations/${m.reservation_id}`} className="mt-0.5 block font-semibold underline">
                                Ver {m.guest ?? "reserva"}
                                {m.unit_code ? ` · ${m.unit_code}` : ""}
                              </Link>
                            ))}
                          </div>
                        ))}
                      </td>
                    )}
                    {canSeeAi && (
                      <td className="px-3 py-3 align-top">
                        <ManualReviewCell
                          reservationId={reservation.id}
                          review={reservation.manualReview}
                          needs={reservation.needsManualReview}
                          canReview={canReview}
                          back={makeHref(month)}
                        />
                      </td>
                    )}
                    <td className="px-3 py-3 text-right align-top">
                      <Link
                        href={`/lodging/reservations/${reservation.id}`}
                        className="inline-flex rounded-lg border border-[#0b4f9c] px-3 py-1.5 text-xs font-semibold text-[#0b4f9c] hover:bg-[#edf4fc]"
                      >
                        Ver reserva
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollX>
        ) : (
          <div className="mt-4 rounded-xl bg-slate-50 p-5 text-sm text-slate-600">
            No hay reservas para este mes y filtro.
          </div>
        )}
      </Panel>
    </>
  );
}

function ManualReviewCell({
  reservationId,
  review,
  needs,
  canReview,
  back,
}: {
  reservationId: string;
  review: ManualReviewState;
  needs: boolean;
  canReview: boolean;
  back: string;
}) {
  const latest = review.latest;
  const when = latest
    ? new Intl.DateTimeFormat("es-CL", { timeZone: "America/Santiago", dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date(latest.reviewed_at))
    : "";
  return (
    <div className="max-w-[260px] text-xs">
      {review.state === "reviewed" && latest ? (
        <>
          <span
            className={`inline-flex rounded-full px-2 py-1 font-semibold ${review.open ? "bg-amber-50 text-amber-800" : "bg-emerald-50 text-emerald-700"}`}
          >
            {review.open ? "Revisada · con pendiente" : "Revisada"}
          </span>
          <span className="mt-1 block font-medium text-slate-700">{REVIEW_OUTCOME_LABELS[latest.outcome]}</span>
          <span className="block text-slate-500">
            {latest.reviewer ?? "Sin nombre"} · {when}
          </span>
          <span className="mt-0.5 block whitespace-pre-line text-slate-600">{latest.comment}</span>
        </>
      ) : review.state === "stale" && latest ? (
        <>
          <span className="inline-flex rounded-full bg-amber-50 px-2 py-1 font-semibold text-amber-800">Cambió desde la revisión</span>
          <span className="mt-1 block text-slate-500">
            Última: {latest.reviewer ?? "Sin nombre"} · {when}
          </span>
        </>
      ) : needs ? (
        <span className="inline-flex rounded-full bg-red-50 px-2 py-1 font-semibold text-red-700">Por revisar</span>
      ) : (
        <span className="text-slate-400">Sin revisión manual</span>
      )}
      {canReview && (
        <ReceiptReviewForm
          reservationId={reservationId}
          back={back}
          label={review.state === "reviewed" ? "Registrar otra revisión" : "Registrar revisión"}
        />
      )}
    </div>
  );
}
