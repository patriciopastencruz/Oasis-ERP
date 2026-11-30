import { loadSharedReceiptTotals, receiptHashes } from "@/modules/lodging/application/receipt-share";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader, Panel } from "@/components/ui/page";
import { ReservationGuestPanel } from "@/components/lodging/reservation-guest-panel";
import { ReceiptReviewForm } from "@/components/lodging/receipt-review-form";
import { REVIEW_OUTCOME_LABELS, mapManualReviews } from "@/modules/lodging/domain/receipt-manual-review";
import { receiptReviewLabels } from "@/modules/lodging/domain/history-report";
import { describeDuplicate, groupDuplicatesByReservation } from "@/modules/lodging/domain/receipt-duplicates";
import { summarizeReceiptReviews, type ReceiptPaymentRow } from "@/modules/lodging/domain/receipt-ai-review";
import { uiLabel } from "@/lib/ui-labels";
import {
  lodgingContext,
  formatDate,
  clp,
} from "@/modules/lodging/application/queries";
import {
  checkInAction,
  checkOutAction,
  registerPaymentAction,
  uploadPaymentReceiptAction,
  openPaymentReceiptAction,
  removePaymentReceiptAction,
  voidPaymentAction,
  changePaymentMethodAction,
  updateImportedReservationInfoAction,
  removeImportedReservationAction,
  updateReservationDatesAction,
  updateReservationDepartureAction,
  updateReservationPriceAction,
} from "@/modules/lodging/application/actions";
import { ConfirmButton } from "@/components/sales/confirm-button";
import { ClpInput } from "@/components/lodging/clp-input";
import {
  ReservationCancellation,
  type CancellationRequest,
  type MoveCandidate,
} from "@/components/lodging/reservation-cancellation";
import { ReservationNoShow } from "@/components/lodging/reservation-no-show";
import { addDays } from "@/modules/lodging/domain/daily-closing";
import { CheckinOnlinePanel } from "@/components/lodging/checkin-online-panel";
import { SurveySharePanel } from "@/components/lodging/survey-share-panel";
import { ArrivalContactPanel } from "@/components/lodging/arrival-contact-panel";
import {
  operationalStatusLabels,
  type OperationalStatus,
} from "@/modules/lodging/domain/operations";
import { reviewPublicLodgingRequestAction } from "@/modules/lodging/application/public-actions";
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id } = await params,
    q = await searchParams;
  const { supabase, ctx, unit } = await lodgingContext();
  const { data: r } = await supabase
    .from("lodging_reservations")
    .select("*,lodging_rooms(name,operational_status),lodging_guests(*)")
    .eq("id", id)
    .single();
  if (!r) notFound();
  const [
    { data: payments },
    { data: summary },
    { data: cancellations },
    { data: housekeepingEnabled },
    { data: manualReviews },
    { data: moveTargets },
  ] = await Promise.all([
    supabase
      .from("lodging_reservation_payments")
      .select("*,lodging_payment_receipts(*)")
      .eq("reservation_id", id)
      .order("paid_at"),
    supabase.rpc("lodging_payment_summary", { target_reservation: id }),
    supabase
      .from("lodging_reservation_cancellations")
      .select(
        "id,status,reason,paid_amount,payments_action,requested_at,decided_at,decision_notes,requester:profiles!lodging_reservation_cancellations_requested_by_fkey(first_name,last_name),decider:profiles!lodging_reservation_cancellations_decided_by_fkey(first_name,last_name)",
      )
      .eq("reservation_id", id)
      .order("requested_at", { ascending: false })
      .limit(1),
    supabase.rpc("lodging_ops_housekeeping_enabled", {
      target_unit: r.business_unit_id,
    }),
    supabase
      .from("lodging_receipt_reviews")
      .select("id,outcome,comment,reviewed_at,reviewer:profiles!lodging_receipt_reviews_reviewed_by_fkey(first_name,last_name)")
      .eq("reservation_id", id)
      .order("reviewed_at", { ascending: false }),
    // Reservas vigentes del mismo huésped o habitación, cerca de estas fechas: destino para trasladar pagos al anular.
    supabase
      .from("lodging_reservations")
      .select("id,check_in,check_out,lodging_rooms(name),lodging_guests(full_name)")
      .eq("business_unit_id", r.business_unit_id)
      .neq("id", id)
      .not("status", "in", "(cancelled,conflict)")
      .or(r.guest_id ? `guest_id.eq.${r.guest_id},room_id.eq.${r.room_id}` : `room_id.eq.${r.room_id}`)
      .gte("check_out", addDays(r.check_in, -30))
      .lte("check_in", addDays(r.check_in, 60))
      .order("check_in")
      .limit(20),
  ]);
  const canReviewReceipts = ctx.permissions.has("lodging.receipts.review");
  const canSeeReceiptReview = canReviewReceipts || ctx.permissions.has("lodging.closings.reports");
  const reviews = mapManualReviews(manualReviews);
  const duplicateResult = canSeeReceiptReview
    ? await supabase.rpc("lodging_receipt_duplicates", {
        target_unit: r.business_unit_id,
        from_date: r.check_in,
        to_date: r.check_out,
        target_reservation: id,
      })
    : null;
  const duplicates = groupDuplicatesByReservation(duplicateResult?.data).get(id) ?? [];
  const sharedTotals = await loadSharedReceiptTotals(
    supabase,
    r.business_unit_id,
    receiptHashes([{ lodging_reservation_payments: payments ?? [] }]),
  );
  const aiReview = summarizeReceiptReviews((payments ?? []) as unknown as ReceiptPaymentRow[], sharedTotals);
  // Sin circuito de aseo e inspección en el hostal, el check-in no espera la inspección.
  const needsInspection = housekeepingEnabled !== false;
  type Person =
    | { first_name: string; last_name: string }
    | { first_name: string; last_name: string }[]
    | null;
  const personName = (p: Person) => {
    const one = Array.isArray(p) ? p[0] : p;
    return one ? `${one.first_name} ${one.last_name}`.trim() : null;
  };
  const lastCancellation = cancellations?.[0];
  const latestCancellation: CancellationRequest | null = lastCancellation
    ? {
        id: lastCancellation.id,
        status: lastCancellation.status,
        reason: lastCancellation.reason,
        paid_amount: Number(lastCancellation.paid_amount),
        requested_at: lastCancellation.requested_at,
        decided_at: lastCancellation.decided_at,
        decision_notes: lastCancellation.decision_notes,
        requester: personName(lastCancellation.requester as Person),
        decider: personName(lastCancellation.decider as Person),
        payments_action: lastCancellation.payments_action,
      }
    : null;
  const ddmm = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
  const moveCandidates: MoveCandidate[] = (moveTargets ?? []).map((t) => {
    const room = Array.isArray(t.lodging_rooms) ? t.lodging_rooms[0] : t.lodging_rooms;
    const guest = Array.isArray(t.lodging_guests) ? t.lodging_guests[0] : t.lodging_guests;
    return { id: t.id, label: `${room?.name ?? "—"} · ${ddmm(t.check_in)} al ${ddmm(t.check_out)} · ${guest?.full_name ?? "sin huésped"}` };
  });
  const s = summary?.[0] ?? {
    total_paid: 0,
    balance: r.total_value,
    payment_status: "pending",
  };
  const guest = Array.isArray(r.lodging_guests)
      ? r.lodging_guests[0]
      : r.lodging_guests,
    room = Array.isArray(r.lodging_rooms)
      ? r.lodging_rooms[0]
      : r.lodging_rooms;
  const field = "rounded-xl border px-3 py-2 text-sm";
  // La primera vez que se completa la info interna de una reserva importada
  // conviene mostrar los campos vacíos (nada de "1" o "0" por defecto que
  // el personal podría dejar pasar sin querer) en vez de los valores
  // placeholder que deja el sync. Si ya se completó antes y solo se está
  // editando, sí se muestran los valores guardados — ahí ya son datos
  // reales, no placeholders.
  const firstFill = r.imported_from_ical && !r.information_complete;
  const originLabel =
    r.origin === "booking"
      ? "Booking"
      : r.origin === "airbnb"
        ? "Airbnb"
        : "externa";
  // Misma regla que remove_lodging_imported_reservation() en la base: quien
  // administra reservas elimina las que empiezan hoy o después; las de días
  // anteriores solo quien tenga lodging.reservations.remove_past.
  const todaySantiago = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
  }).format(new Date());
  // Fecha y hora de ahora en Santiago para el pago: es el valor por defecto y el máximo (no se registran pagos futuros).
  const paymentStatusLabel: Record<string, string> = { voided: "Anulado", refunded: "Devuelto", pending: "Pendiente" };
  const santiagoNowLocal = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(new Date())
    .replace(" ", "T");
  const canManage = ctx.permissions.has("lodging.reservations.manage");
  // Fechas y precio siguen la misma regla (también en la base): reservas
  // directas no anuladas; con check-out, solo el administrador o superior.
  const canCorrectAfterCheckout = ctx.permissions.has(
    "lodging.reservations.cancel_approve",
  );
  const canEditDates =
    canManage &&
    !r.imported_from_ical &&
    r.status !== "cancelled" &&
    (r.status !== "checked_out" || canCorrectAfterCheckout);
  // Corregir precio: reservas directas no anuladas; con check-out, solo el administrador o superior.
  const canEditPrice =
    canManage &&
    !r.imported_from_ical &&
    r.status !== "cancelled" &&
    (r.status !== "checked_out" || canCorrectAfterCheckout);
  const removable =
    canManage &&
    r.imported_from_ical &&
    !["cancelled", "checked_in", "checked_out"].includes(r.status);
  const canRemove =
    removable &&
    (r.check_in >= todaySantiago ||
      ctx.permissions.has("lodging.reservations.remove_past"));
  return (
    <>
      <PageHeader
        eyebrow={`${unit.name} · Reserva`}
        title={
          guest?.full_name || `Reserva ${r.origin} — información pendiente`
        }
        description={`${room?.name} · ${formatDate(r.check_in)} → ${formatDate(r.check_out)}`}
      />
      {q.success && (
        <p className="mb-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700">
          {q.success}
        </p>
      )}
      {q.error && (
        <p className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">
          {q.error}
        </p>
      )}
      {r.simultaneous && (
        <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Reserva simultánea: esta habitación tiene otra reserva en las mismas fechas.
        </p>
      )}
      {r.imported_from_ical && (
        <p className="mb-4 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800">
          Esta reserva proviene de Booking/Airbnb. Los cambios de la reserva
          original deben realizarse en la plataforma de origen.
        </p>
      )}
      {removable && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <p className="max-w-2xl text-slate-600">
            {canRemove
              ? "¿Ya no corresponde esta reserva importada? Puedes eliminarla: libera la fecha en Oasis y queda registrada en la auditoría. La reserva en Booking/Airbnb no se modifica."
              : "Las reservas importadas de días anteriores solo las puede eliminar el administrador."}
          </p>
          {canRemove && (
            <form action={removeImportedReservationAction}>
              <input type="hidden" name="reservation_id" value={id} />
              <ConfirmButton
                message="¿Eliminar esta reserva importada? Dejará de verse en el calendario de Oasis."
                className="rounded-xl border border-red-300 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
              >
                Eliminar reserva
              </ConfirmButton>
            </form>
          )}
        </div>
      )}
      <ReservationCancellation
        reservationId={id}
        status={r.status}
        importedFromIcal={r.imported_from_ical}
        totalPaid={Number(s.total_paid)}
        cancellationReason={r.cancellation_reason}
        latest={latestCancellation}
        canRequest={ctx.permissions.has("lodging.reservations.cancel_request")}
        canApprove={ctx.permissions.has("lodging.reservations.cancel_approve")}
        startsTodayOrLater={r.check_in >= todaySantiago}
        paymentsRetained={Boolean(r.payments_retained)}
        moveCandidates={moveCandidates}
        canVoidPayments={ctx.permissions.has("lodging.payments.void") || ctx.permissions.has("lodging.reservations.cancel_approve")}
        canSettlePayments={ctx.permissions.has("lodging.payments.manage") || ctx.permissions.has("lodging.reservations.cancel_approve")}
      />
      <ReservationNoShow
        reservationId={id}
        status={r.status}
        noShow={Boolean(r.no_show)}
        noShowAt={r.no_show_at}
        totalPaid={Number(s.total_paid)}
        startsOnOrBeforeToday={r.check_in <= todaySantiago}
        canMark={canManage}
        canUnmark={ctx.permissions.has("lodging.reservations.cancel_approve")}
      />
      {r.origin === "public_web" && r.status === "pending" && (
        <Panel className="mb-4 border-amber-200 bg-amber-50">
          <h2 className="font-semibold text-amber-900">
            Solicitud de reserva desde el sitio web
          </h2>
          <p className="mt-1 text-sm text-amber-800">
            Revisa el comprobante adjunto abajo antes de confirmar. La fecha ya
            está retenida para esta habitación mientras la revisas.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <form action={reviewPublicLodgingRequestAction}>
              <input type="hidden" name="reservation_id" value={id} />
              <input type="hidden" name="decision" value="confirm" />
              <button className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white">
                Confirmar reserva
              </button>
            </form>
            <form action={reviewPublicLodgingRequestAction}>
              <input type="hidden" name="reservation_id" value={id} />
              <input type="hidden" name="decision" value="reject" />
              <button className="rounded-xl border border-red-300 px-4 py-2 text-sm font-semibold text-red-700">
                Rechazar
              </button>
            </form>
          </div>
        </Panel>
      )}
      {r.imported_from_ical && guest && (
        <Panel className="mb-4">
          <h2 className="font-semibold">Completar información interna</h2>
          <p className="mt-1 text-xs text-slate-500">
            Estos datos quedan solo en Oasis y no se envían al canal.
          </p>
          <form
            action={updateImportedReservationInfoAction}
            className="mt-4 grid gap-3 md:grid-cols-4"
          >
            <input type="hidden" name="reservation_id" value={id} />
            <input type="hidden" name="guest_id" value={guest.id} />
            <input
              name="full_name"
              required
              defaultValue={
                firstFill ? `Reserva ${originLabel}` : guest.full_name
              }
              placeholder="Nombre del huésped"
              className={field}
            />
            <input
              name="phone"
              required
              defaultValue={firstFill ? "" : guest.phone}
              placeholder="Teléfono"
              className={field}
            />
            <input
              name="email"
              type="email"
              defaultValue={guest.email ?? ""}
              placeholder="Correo"
              className={field}
            />
            <input
              name="document"
              defaultValue={guest.document ?? ""}
              placeholder="Documento"
              className={field}
            />
            <input
              name="guest_count"
              type="number"
              min="1"
              required
              defaultValue={firstFill ? undefined : r.guest_count}
              placeholder="N° de huéspedes"
              className={field}
            />
            <input
              name="total_value"
              type="number"
              min="0"
              defaultValue={
                firstFill || !(Number(r.total_value) > 0)
                  ? undefined
                  : r.total_value
              }
              placeholder="Valor total"
              className={field}
            />
            <input
              name="commission"
              type="number"
              min="0"
              defaultValue={
                firstFill || !(Number(r.commission) > 0)
                  ? undefined
                  : r.commission
              }
              placeholder="Comisión"
              className={field}
            />
            <input
              name="estimated_arrival"
              type="time"
              defaultValue={r.estimated_arrival ?? ""}
              className={field}
            />
            <input
              name="company_name"
              defaultValue={r.company_name ?? ""}
              placeholder="Empresa"
              className={field}
            />
            <input
              name="license_plate"
              defaultValue={r.license_plate ?? ""}
              placeholder="Patente"
              className={field}
            />
            <input
              name="notes"
              defaultValue={r.notes ?? ""}
              placeholder="Observaciones"
              className={`${field} md:col-span-2`}
            />
            <button className="rounded-xl bg-[#0b4f9c] px-4 py-2 text-sm font-semibold text-white md:col-span-4">
              Guardar información interna
            </button>
          </form>
        </Panel>
      )}
      {canEditPrice && (
        <details className="mb-4 rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <summary className="cursor-pointer font-semibold text-slate-800">
            Corregir precio
          </summary>
          <p className="mt-2 text-xs text-slate-500">
            Actual: {r.nights} noche{r.nights === 1 ? "" : "s"} ×{" "}
            {clp.format(Number(r.nightly_rate))}
            {Number(r.discount)
              ? ` − descuento ${clp.format(Number(r.discount))}`
              : ""}
            {Number(r.surcharge)
              ? ` + recargo ${clp.format(Number(r.surcharge))}`
              : ""}{" "}
            = <b>{clp.format(Number(r.total_value))}</b>. El nuevo total lo
            calcula el sistema y queda en la auditoría con el motivo.
          </p>
          <form
            action={updateReservationPriceAction}
            className="mt-3 grid gap-3 sm:grid-cols-3"
          >
            <input type="hidden" name="reservation_id" value={id} />
            <label className="grid gap-1 text-sm font-medium text-slate-700">
              Tarifa por noche
              <ClpInput
                name="nightly_rate"
                defaultValue={String(Number(r.nightly_rate))}
                className={field}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-slate-700">
              Descuento
              <ClpInput
                name="discount"
                defaultValue={String(Number(r.discount))}
                className={field}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-slate-700">
              Recargo
              <ClpInput
                name="surcharge"
                defaultValue={String(Number(r.surcharge))}
                className={field}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-slate-700 sm:col-span-3">
              Motivo de la corrección
              <input
                name="reason"
                required
                minLength={5}
                maxLength={500}
                placeholder="Ej.: la tarifa se ingresó mal al crear la reserva"
                className={field}
              />
            </label>
            <div className="sm:col-span-3">
              <button className="rounded-xl bg-[#0b4f9c] px-4 py-2 text-sm font-semibold text-white">
                Guardar precio
              </button>
            </div>
          </form>
        </details>
      )}
      {canEditDates && (
        <Panel className="mb-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-semibold">Editar fechas</h2>
              <p className="mt-1 text-xs text-slate-500">
                Al guardar se recalculan las noches y el total usando la tarifa,
                descuento y recargo de esta reserva.
              </p>
            </div>
          </div>
          <form
            action={updateReservationDatesAction}
            className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
          >
            <input type="hidden" name="reservation_id" value={id} />
            <label className="grid gap-1 text-sm font-medium text-slate-700">
              Entrada
              <input
                name="check_in"
                type="date"
                required
                defaultValue={r.check_in}
                className={field}
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-slate-700">
              Salida
              <input
                name="check_out"
                type="date"
                required
                defaultValue={r.check_out}
                className={field}
              />
            </label>
            <button className="rounded-xl bg-[#0b4f9c] px-4 py-2 text-sm font-semibold text-white">
              Guardar fechas
            </button>
          </form>
        </Panel>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel className="lg:col-span-2">
          <h2 className="font-semibold">Resumen de la estadía</h2>
          <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-slate-500">Origen</dt>
              <dd className="font-semibold capitalize">{r.origin}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Personas</dt>
              <dd>{r.guest_count}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Teléfono</dt>
              <dd>{guest?.phone || "Pendiente"}</dd>
            </div>
            {guest?.email && (
              <div>
                <dt className="text-slate-500">Correo</dt>
                <dd className="break-all">{guest.email}</dd>
              </div>
            )}
            {guest?.document && (
              <div>
                <dt className="text-slate-500">Documento</dt>
                <dd>{guest.document}</dd>
              </div>
            )}
            {guest?.nationality && (
              <div>
                <dt className="text-slate-500">Nacionalidad</dt>
                <dd>{guest.nationality}</dd>
              </div>
            )}
            <div>
              <dt className="text-slate-500">Llegada estimada</dt>
              <dd>{r.estimated_arrival || "Sin informar"}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Salida estimada</dt>
              <dd>{r.estimated_departure?.slice(0, 5) || "Sin informar"}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-slate-500">Observaciones</dt>
              <dd>{r.notes || "Sin observaciones"}</dd>
            </div>
          </dl>
          {canManage &&
            !["cancelled", "checked_out", "conflict"].includes(r.status) && (
              <form
                action={updateReservationDepartureAction}
                className="mt-4 flex flex-wrap items-end gap-2"
              >
                <input type="hidden" name="reservation_id" value={id} />
                <label className="grid gap-1 text-sm font-medium text-slate-700">
                  Hora aproximada de salida
                  <input
                    name="estimated_departure"
                    type="time"
                    defaultValue={r.estimated_departure?.slice(0, 5) ?? ""}
                    className={field}
                  />
                </label>
                <button className="rounded-xl border border-[#0b4f9c] px-4 py-2 text-sm font-semibold text-[#0b4f9c]">
                  Guardar hora de salida
                </button>
              </form>
            )}
          <div className="mt-5 flex flex-wrap gap-2">
            {r.status === "confirmed" && (r.check_in > todaySantiago || r.check_out < todaySantiago) && (
              <p className="text-sm text-slate-500">El check-in se hace entre la fecha de llegada y la de salida.</p>
            )}
            {r.status === "confirmed" && r.check_in <= todaySantiago && r.check_out >= todaySantiago &&
              (!needsInspection || room?.operational_status === "inspected" ? (
                <form action={checkInAction}>
                  <input type="hidden" name="reservation_id" value={id} />
                  <button className="rounded-xl bg-[#0b4f9c] px-4 py-2 text-sm font-semibold text-white">
                    Realizar check-in
                  </button>
                </form>
              ) : (
                <div className="w-full rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
                  <p className="font-semibold text-amber-900">
                    Esta habitación todavía no ha sido liberada por inspección
                    {room?.operational_status
                      ? ` (estado: ${operationalStatusLabels[room.operational_status as OperationalStatus] ?? room.operational_status})`
                      : ""}
                    .
                  </p>
                  <p className="mt-1 text-amber-800">
                    Recepción debe aprobarla en el portal operativo antes del
                    check-in.
                  </p>
                  {ctx.permissions.has("lodging.checkin.override") && (
                    <form
                      action={checkInAction}
                      className="mt-3 flex flex-wrap gap-2"
                    >
                      <input type="hidden" name="reservation_id" value={id} />
                      <input
                        name="override_reason"
                        required
                        minLength={5}
                        maxLength={300}
                        placeholder="Motivo del check-in forzado"
                        className="min-w-60 flex-1 rounded-xl border bg-white px-3 py-2 text-sm"
                      />
                      <ConfirmButton
                        message="¿Forzar el check-in sin inspección? Quedará registrado en auditoría."
                        className="rounded-xl bg-amber-700 px-4 py-2 text-sm font-semibold text-white"
                      >
                        Forzar check-in
                      </ConfirmButton>
                    </form>
                  )}
                </div>
              ))}
            {r.status === "checked_in" && (
              <form action={checkOutAction}>
                <input type="hidden" name="reservation_id" value={id} />
                <button className="rounded-xl bg-[#083f7d] px-4 py-2 text-sm font-semibold text-white">
                  Realizar check-out
                </button>
              </form>
            )}
            <Link
              href={`/lodging/reservations/new?check_in=${r.check_out}&main_reservation_id=${id}&stay_group_id=${r.stay_group_id}&relation_type=extension`}
              className="rounded-xl border px-4 py-2 text-sm font-semibold"
            >
              Extender estadía
            </Link>
          </div>
        </Panel>
        <Panel>
          <h2 className="font-semibold">Estado del pago</h2>
          <b className="mt-3 block text-2xl">
            {clp.format(Number(s.total_paid))}
          </b>
          <p className="text-sm text-slate-500">
            de {clp.format(Number(r.total_value))}
          </p>
          <p className="mt-3 rounded-lg bg-slate-100 p-2 text-sm">
            Saldo: <b>{clp.format(Number(s.balance))}</b>
          </p>
          <p className="mt-2 text-xs capitalize text-slate-500">
            {uiLabel(s.payment_status)}
          </p>
        </Panel>
      </div>
      <div className="mt-4 grid items-start gap-4 lg:grid-cols-2">
        <ArrivalContactPanel reservation={{ id: r.id, status: r.status, origin: r.origin }} canManage={canManage} />
        <CheckinOnlinePanel
          reservation={{ id: r.id, status: r.status, check_in: r.check_in, origin: r.origin }}
          unitName={unit.name}
          guest={guest ? { full_name: guest.full_name, phone: guest.phone } : null}
          canManage={canManage}
        />
      </div>
      <div className="mt-4">
        <ReservationGuestPanel
          reservation={{ id: r.id, status: r.status, origin: r.origin, imported_from_ical: !!r.imported_from_ical }}
          guest={guest ?? null}
          canManage={canManage}
        />
      </div>
      <SurveySharePanel
        reservation={{ status: r.status, origin: r.origin, room_id: r.room_id }}
        unitName={unit.name}
        guest={guest ? { full_name: guest.full_name, phone: guest.phone } : null}
      />
      <Panel className="mt-4">
        <h2 className="font-semibold">Registrar nuevo pago</h2>
        {["cancelled", "conflict"].includes(r.status) ? (
          <p className="mt-2 text-sm text-slate-500">La reserva está anulada: no se registran pagos nuevos. Si el dinero es de otra estadía, regístralo en esa reserva.</p>
        ) : (
        <form
          action={registerPaymentAction}
          className="mt-4 grid gap-3 md:grid-cols-4"
        >
          <input type="hidden" name="reservation_id" value={id} />
          <input type="hidden" name="company_id" value={r.company_id} />
          <input
            type="hidden"
            name="business_unit_id"
            value={r.business_unit_id}
          />
          <select name="type" className={field}>
            <option value="partial">Pago parcial</option>
            <option value="total">Pago total</option>
            <option value="check_in">Pago de check-in</option>
            <option value="check_out">Pago de check-out</option>
            <option value="refund">Devolución</option>
          </select>
          <select name="payment_method" className={field}>
            <option value="transfer">Transferencia</option>
            <option value="cash">Efectivo</option>
            <option value="card">Tarjeta</option>
            <option value="booking">Booking</option>
            <option value="airbnb">Airbnb</option>
            <option value="company">Empresa</option>
            <option value="other">Otro</option>
          </select>
          <input
            name="amount"
            type="number"
            min="1"
            required
            placeholder="Monto"
            className={field}
          />
          <input
            name="paid_at"
            type="datetime-local"
            required
            defaultValue={santiagoNowLocal}
            max={santiagoNowLocal}
            className={field}
          />
          <input
            name="operation_number"
            placeholder="Nº operación"
            className={field}
          />
          <input name="bank" placeholder="Banco" className={field} />
          <input name="notes" placeholder="Observación" className={field} />
          <button className="rounded-xl bg-[#0b4f9c] px-4 py-2 text-sm font-semibold text-white">
            Registrar pago
          </button>
        </form>
        )}
        <div className="mt-6 space-y-3">
          {(payments ?? []).map((p) => (
            <div
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm"
            >
              <div className={p.status === "confirmed" ? "" : "opacity-60"}>
                <b className={p.status === "voided" ? "line-through" : ""}>{clp.format(Number(p.amount))}</b>
                <span className="ml-2 capitalize text-slate-500">
                  {uiLabel(p.type)} · {uiLabel(p.payment_method)}
                </span>
                {p.status !== "confirmed" && (
                  <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    {paymentStatusLabel[p.status] ?? p.status}
                  </span>
                )}
                <span className="block text-xs text-slate-400">
                  {new Intl.DateTimeFormat("es-CL", {
                    timeZone: "America/Santiago",
                    dateStyle: "short",
                    timeStyle: "short",
                    hour12: false,
                  }).format(new Date(p.paid_at))}
                </span>
              </div>
              <div className="flex gap-2">
                {(p.lodging_payment_receipts ?? [])
                  .filter(
                    (receipt: { deleted_at: string | null }) =>
                      !receipt.deleted_at,
                  )
                  .map(
                    (receipt: {
                      id: string;
                      private_path: string;
                      original_name: string;
                      deleted_at: string | null;
                    }) => (
                      <div
                        key={receipt.id}
                        className="rounded-lg bg-slate-50 p-2"
                      >
                        <div className="flex items-center gap-2">
                          <form action={openPaymentReceiptAction}>
                            <input
                              type="hidden"
                              name="path"
                              value={receipt.private_path}
                            />
                            <button className="text-xs font-semibold text-[#0b4f9c]">
                              Ver {receipt.original_name}
                            </button>
                          </form>
                        </div>
                        <div className="mt-1 flex gap-2">
                          <form action={removePaymentReceiptAction}>
                            <input
                              type="hidden"
                              name="receipt_id"
                              value={receipt.id}
                            />
                            <input
                              type="hidden"
                              name="reservation_id"
                              value={id}
                            />
                            <ConfirmButton
                              message={`¿Eliminar el comprobante "${receipt.original_name}"?`}
                              className="text-xs font-semibold text-red-600"
                            >
                              Quitar
                            </ConfirmButton>
                          </form>
                        </div>
                      </div>
                    ),
                  )}
                {p.status === "confirmed" && (
                <form
                  action={uploadPaymentReceiptAction}
                  className="flex items-center gap-2"
                >
                  <input type="hidden" name="payment_id" value={p.id} />
                  <input type="hidden" name="reservation_id" value={id} />
                  <input type="hidden" name="company_id" value={r.company_id} />
                  <input
                    type="hidden"
                    name="business_unit_id"
                    value={r.business_unit_id}
                  />
                  <input
                    name="receipt"
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,.webp"
                    required
                    className="max-w-40 text-xs"
                  />
                  <button className="rounded-lg border px-2 py-1 text-xs">
                    Adjuntar
                  </button>
                </form>
                )}
                {ctx.permissions.has("lodging.payments.manage") && p.status === "confirmed" && (
                  <details className="relative">
                    <summary className="cursor-pointer list-none rounded-lg border px-2 py-1 text-xs font-semibold text-[#0b4f9c]">
                      Cambiar medio
                    </summary>
                    <form
                      action={changePaymentMethodAction}
                      className="absolute right-0 z-20 mt-1 w-64 space-y-2 rounded-xl border bg-white p-3 shadow-lg"
                    >
                      <input type="hidden" name="payment_id" value={p.id} />
                      <input type="hidden" name="reservation_id" value={id} />
                      <label className="block text-xs font-semibold text-slate-600">
                        Medio correcto
                        <select name="payment_method" defaultValue="" required className="mt-1 w-full rounded-lg border px-2 py-1 text-sm font-normal">
                          <option value="" disabled>Elige…</option>
                          {[
                            ["transfer", "Transferencia"],
                            ["cash", "Efectivo"],
                            ["card", "Tarjeta"],
                            ["booking", "Booking"],
                            ["airbnb", "Airbnb"],
                            ["company", "Empresa"],
                            ["other", "Otro"],
                          ]
                            .filter(([value]) => value !== p.payment_method)
                            .map(([value, label]) => (
                              <option key={value} value={value}>{label}</option>
                            ))}
                        </select>
                      </label>
                      <input
                        name="reason"
                        required
                        minLength={3}
                        maxLength={300}
                        placeholder="Motivo (ej.: el voucher es de tarjeta)"
                        className="w-full rounded-lg border px-2 py-1 text-sm"
                      />
                      <button className="w-full rounded-lg bg-[#0b4f9c] px-2 py-1.5 text-xs font-semibold text-white">
                        Guardar cambio
                      </button>
                      <p className="text-[11px] leading-snug text-slate-500">
                        Se conserva el pago y su comprobante; queda registrado quién lo cambió. Si el cierre de ese día ya se emitió, solo administración puede hacerlo.
                      </p>
                    </form>
                  </details>
                )}
                {ctx.permissions.has("lodging.payments.void") &&
                  p.status === "confirmed" && (
                    <form
                      action={voidPaymentAction}
                      className="flex items-center gap-1"
                    >
                      <input type="hidden" name="payment_id" value={p.id} />
                      <input type="hidden" name="reservation_id" value={id} />
                      <input
                        name="void_reason"
                        required
                        minLength={3}
                        placeholder="Motivo"
                        className="w-24 rounded-lg border px-2 py-1 text-xs"
                      />
                      <button className="text-xs font-semibold text-red-600">
                        Anular
                      </button>
                    </form>
                  )}
              </div>
            </div>
          ))}
        </div>
      </Panel>
      {canSeeReceiptReview && (
        <Panel className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Revisión de comprobantes</h2>
            <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">
              Revisión automática: {receiptReviewLabels[aiReview.status]}
            </span>
          </div>
          {duplicates.map((duplicate) => (
            <div key={duplicate.kind} className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              <b>Posible comprobante repetido</b>
              <span className="block">{describeDuplicate(duplicate)}.</span>
              <span className="block text-xs text-red-700/80">
                Los pagos que lo usan suman {clp.format(duplicate.groupTotal)}
                {duplicate.receiptAmount !== null ? ` y el comprobante cubre ${clp.format(duplicate.receiptAmount)}.` : "; no se leyó el monto del comprobante."}
              </span>
              {duplicate.matches.map((m) => (
                <Link key={m.payment_id} href={`/lodging/reservations/${m.reservation_id}`} className="mt-1 block text-xs font-semibold underline">
                  Ver la reserva de {m.guest ?? "otro huésped"}
                  {m.unit_code ? ` · ${m.unit_code}` : ""} ({clp.format(m.amount)})
                </Link>
              ))}
            </div>
          ))}
          {reviews.length ? (
            <ul className="mt-3 space-y-2">
              {reviews.map((review) => (
                <li key={review.id} className="rounded-xl border p-3 text-sm">
                  <b>{REVIEW_OUTCOME_LABELS[review.outcome]}</b>
                  <span className="ml-2 text-xs text-slate-500">
                    {review.reviewer ?? "Sin nombre"} ·{" "}
                    {new Intl.DateTimeFormat("es-CL", {
                      timeZone: "America/Santiago",
                      dateStyle: "short",
                      timeStyle: "short",
                      hour12: false,
                    }).format(new Date(review.reviewed_at))}
                  </span>
                  <span className="mt-1 block whitespace-pre-line text-slate-600">{review.comment}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-slate-500">Aún nadie ha dejado constancia de revisar los comprobantes de esta reserva.</p>
          )}
          {canReviewReceipts && (
            <ReceiptReviewForm reservationId={id} back={`/lodging/reservations/${id}`} open />
          )}
        </Panel>
      )}
    </>
  );
}
