"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/modules/platform/auth/application/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { parseIcal, ratesFromForm, totalForStay } from "../domain/reservations";
import { detectedMime } from "../domain/receipts";
import { fetchIcal, assertSafeIcalUrl } from "./security";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { dispatchApprovalEmails } from "@/lib/notifications/approval-email";
import { reviewAndSavePaymentReceipt } from "./receipt-ai-review";
import { DOCUMENT_PHOTO_ERROR, readDocumentPhotos } from "../domain/guest-documents";
import { saveReservationDocuments } from "./guest-documents";

const uuid = z.string().uuid();
const text = z.string().trim().min(1);
const date = z.string().date();
const origins = z.enum([
  "direct",
  "whatsapp",
  "company",
  "booking",
  "airbnb",
  "other",
]);

// El input <input type="datetime-local"> del formulario de pagos entrega
// "YYYY-MM-DDTHH:mm" en hora de pared de Santiago, sin offset ni "Z" --
// z.string().datetime() de Zod v4 exige el sufijo "Z" y siempre la rechaza
// ("Invalid ISO datetime"), así que nunca se pudo registrar un pago desde
// el formulario. Convertimos manualmente a un instante UTC real, tomando
// en cuenta el horario de verano de Chile (el offset cambia entre -3 y -4).
function santiagoLocalToUtcIso(local: string) {
  const guessUtc = new Date(`${local}${local.length === 16 ? ":00" : ""}Z`);
  const offsetLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Santiago",
    timeZoneName: "shortOffset",
  })
    .formatToParts(guessUtc)
    .find((p) => p.type === "timeZoneName")!.value;
  const [, sign, hours, minutes] = offsetLabel.match(
    /GMT([+-])(\d+)(?::(\d+))?/,
  )!;
  const offsetMs =
    (Number(hours) * 60 + Number(minutes ?? 0)) *
    60_000 *
    (sign === "-" ? 1 : -1);
  return new Date(guessUtc.getTime() + offsetMs).toISOString();
}

function go(path: string, key: "success" | "error", message: string): never {
  const separator = path.includes("?") ? "&" : "?";
  redirect(`${path}${separator}${key}=${encodeURIComponent(message)}`);
}
function allowedUnit(
  ctx: Awaited<ReturnType<typeof requirePermission>>,
  companyId: string,
  unitId: string,
) {
  return ctx.units.some((u) => u.id === unitId && u.company_id === companyId);
}

export async function createRoomAction(form: FormData) {
  const ctx = await requirePermission("lodging.rooms.manage");
  const parsed = z
    .object({
      company_id: uuid,
      business_unit_id: uuid,
      code: text.max(20),
      name: text.max(80),
      room_type: z.string().trim().min(2).max(60),
      description: z.string().trim().max(300),
      capacity: z.coerce.number().int().positive(),
      base_rate: z.coerce.number().min(0),
      display_order: z.coerce.number().int().min(0),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success)
    go("/lodging/rooms", "error", parsed.error.issues[0].message);
  if (!allowedUnit(ctx, parsed.data.company_id, parsed.data.business_unit_id))
    go("/lodging/rooms", "error", "Unidad no autorizada.");
  const s = await createSupabaseServerClient();
  const { error } = await s
    .from("lodging_rooms")
    .insert({
      ...parsed.data,
      rates_by_guests: ratesFromForm((k) => form.get(k)),
    });
  if (error)
    go(
      "/lodging/rooms",
      "error",
      error.code === "23505"
        ? "Ya existe una habitación con ese código."
        : "No fue posible crear la habitación.",
    );
  revalidatePath("/lodging");
  go("/lodging/rooms", "success", "Habitación creada correctamente.");
}

export async function updateRoomAction(form: FormData) {
  await requirePermission("lodging.rooms.manage");
  const id = uuid.parse(form.get("room_id"));
  const values = z
    .object({
      name: text.max(80),
      room_type: z.string().trim().min(2).max(60),
      description: z.string().trim().max(300),
      capacity: z.coerce.number().int().positive(),
      base_rate: z.coerce.number().min(0),
      status: z.enum([
        "available",
        "occupied",
        "cleaning",
        "maintenance",
        "out_of_service",
      ]),
      display_order: z.coerce.number().int().min(0),
      active: z.enum(["true", "false"]).transform((v) => v === "true"),
    })
    .parse(Object.fromEntries(form));
  const s = await createSupabaseServerClient();
  const { error } = await s
    .from("lodging_rooms")
    .update({ ...values, rates_by_guests: ratesFromForm((k) => form.get(k)) })
    .eq("id", id);
  if (error)
    go(
      `/lodging/rooms?room=${id}`,
      "error",
      "No fue posible actualizar la habitación.",
    );
  revalidatePath("/lodging");
  go(
    `/lodging/rooms?room=${id}`,
    "success",
    "Habitación actualizada. La tarifa nueva solo aplica a futuras reservas directas.",
  );
}

export async function createReservationAction(form: FormData) {
  await requirePermission("lodging.reservations.manage");
  const parsed = z
    .object({
      room_id: uuid,
      guest_name: text.max(160),
      phone: text.max(50),
      email: z.string().trim().max(160),
      document: z.string().trim().max(80),
      nationality: z.string().trim().max(80).optional().default(""),
      check_in: date,
      check_out: date,
      guest_count: z.coerce.number().int().positive(),
      origin: origins,
      nightly_rate: z.coerce.number().min(0),
      discount: z.coerce.number().min(0),
      surcharge: z.coerce.number().min(0),
      company_name: z.string().trim().max(160),
      estimated_arrival: z.string().trim().max(8),
      estimated_departure: z.string().trim().max(8).optional(),
      notes: z.string().trim().max(1000),
      license_plate: z.string().trim().max(30),
      payment_option: z.enum(["none", "deposit", "total"]),
      payment_amount: z.coerce.number().min(0),
      payment_method: z.enum([
        "transfer",
        "cash",
        "card",
        "booking",
        "airbnb",
        "company",
        "other",
      ]),
      operation_number: z.string().trim().max(100),
      bank: z.string().trim().max(100),
      payment_notes: z.string().trim().max(300),
      main_reservation_id: z.string().optional().default(""),
      stay_group_id: z.string().optional().default(""),
      relation_type: z.string().optional().default(""),
      allow_overlap: z.string().optional(),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success)
    go("/lodging/reservations/new", "error", parsed.error.issues[0].message);
  // La foto del documento se revisa antes de crear la reserva: si no sirve, no se crea nada a medias.
  const photos = await readDocumentPhotos(form);
  if (photos === "invalid") go("/lodging/reservations/new", "error", DOCUMENT_PHOTO_ERROR);
  let total: number;
  try {
    total = totalForStay({
      checkIn: parsed.data.check_in,
      checkOut: parsed.data.check_out,
      nightlyRate: parsed.data.nightly_rate,
      discount: parsed.data.discount,
      surcharge: parsed.data.surcharge,
    });
  } catch (e) {
    go(
      "/lodging/reservations/new",
      "error",
      e instanceof Error ? e.message : "Fechas inválidas.",
    );
  }
  const amount =
    parsed.data.payment_option === "none"
      ? 0
      : parsed.data.payment_option === "total"
        ? total
        : parsed.data.payment_amount;
  if (amount > total && parsed.data.payment_option !== "total")
    go(
      "/lodging/reservations/new",
      "error",
      "El abono supera el total de la reserva.",
    );
  const s = await createSupabaseServerClient();
  const { data, error } = await s.rpc("create_lodging_reservation", {
    payload: {
      ...parsed.data,
      // Reserva simultánea: solo cuando recepción la pidió; la base verifica que de verdad se cruce con otra.
      allow_overlap: parsed.data.allow_overlap === "on",
      total_value: total,
      payment_amount: amount,
      payment_type:
        parsed.data.payment_option === "total" ? "total" : "deposit",
      paid_at: new Date().toISOString(),
    },
  });
  if (error) {
    const conflict =
      error.code === "23P01" || /conflict|exclusion/i.test(error.message);
    go(
      "/lodging/reservations/new",
      "error",
      conflict
        ? "La habitación ya está reservada en esas fechas. Si corresponde, marca «Reserva simultánea» para cargarla igual."
        : error.message.includes("capacidad")
          ? error.message
          : /fecha del pago|ya fue emitido/i.test(error.message)
            ? paymentGuardError(error)
            : "No fue posible crear la reserva.",
    );
  }
  // La hora de salida es solo informativa: si no se pudo guardar, la reserva
  // igual queda creada y se puede informar después desde su detalle.
  if (parsed.data.estimated_departure)
    await s.rpc("set_lodging_reservation_departure", {
      target_reservation: data,
      departure: parsed.data.estimated_departure,
    });
  // El documento se guarda aparte: si falla, la reserva igual queda creada y se adjunta desde su ficha.
  const documentFailure = await saveReservationDocuments(s, data as string, photos as Exclude<typeof photos, "invalid">);
  revalidatePath("/lodging");
  if (documentFailure)
    go(
      `/lodging/reservations/${data}`,
      "error",
      "Reserva creada, pero no se pudo guardar el documento. Adjúntalo desde «Datos del huésped y documento de identidad».",
    );
  go(
    `/lodging/reservations/${data}`,
    "success",
    "Reserva creada correctamente.",
  );
}

export async function updateReservationDepartureAction(form: FormData) {
  await requirePermission("lodging.reservations.manage");
  const parsed = z
    .object({
      reservation_id: uuid,
      estimated_departure: z
        .string()
        .trim()
        .regex(/^(\d{2}:\d{2})?$/, "Hora no válida."),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success)
    go("/lodging/arrivals", "error", "Hora de salida no válida.");
  const { reservation_id, estimated_departure } = parsed.data!;
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("set_lodging_reservation_departure", {
    target_reservation: reservation_id,
    departure: estimated_departure || null,
  });
  if (error)
    go(
      `/lodging/reservations/${reservation_id}`,
      "error",
      error.message.includes("ya no admite")
        ? error.message
        : "No fue posible guardar la hora de salida.",
    );
  revalidatePath("/lodging/arrivals");
  revalidatePath(`/lodging/reservations/${reservation_id}`);
  go(
    `/lodging/reservations/${reservation_id}`,
    "success",
    estimated_departure
      ? "Hora de salida guardada."
      : "Hora de salida eliminada.",
  );
}

export async function updateReservationDatesAction(form: FormData) {
  await requirePermission("lodging.reservations.manage");
  const parsed = z
    .object({
      reservation_id: uuid,
      check_in: date,
      check_out: date,
    })
    .refine((values) => values.check_out > values.check_in, {
      message: "La fecha de salida debe ser posterior a la fecha de entrada.",
      path: ["check_out"],
    })
    .safeParse(Object.fromEntries(form));
  const reservationId = form.get("reservation_id");
  const back = uuid.safeParse(reservationId).success
    ? `/lodging/reservations/${reservationId}`
    : "/lodging";
  if (!parsed.success) go(back, "error", parsed.error.issues[0].message);

  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("update_lodging_reservation_dates", {
    target_reservation: parsed.data.reservation_id,
    new_check_in: parsed.data.check_in,
    new_check_out: parsed.data.check_out,
  });
  if (error) {
    const conflict =
      error.code === "23P01" || /conflict|exclusion|ya esta reservada/i.test(error.message);
    go(
      back,
      "error",
      conflict
        ? "La habitación ya está reservada en esas fechas."
        : error.code === "P0001"
          ? error.message
          : "No fue posible actualizar las fechas.",
    );
  }

  revalidatePath("/lodging");
  revalidatePath("/lodging/reservations");
  revalidatePath(back);
  go(
    back,
    "success",
    "Fechas actualizadas. Las noches y el total fueron recalculados.",
  );
}

/** Corregir tarifa, descuento o recargo de una reserva directa; la base recalcula el total. */
export async function updateReservationPriceAction(form: FormData) {
  await requirePermission("lodging.reservations.manage");
  const parsed = uuid.safeParse(form.get("reservation_id"));
  if (!parsed.success) go("/lodging", "error", "Reserva inválida.");
  const back = `/lodging/reservations/${parsed.data}`;
  const amount = (key: string) => {
    const digits = String(form.get(key) ?? "").replace(/\D/g, "");
    return digits ? Number(digits) : 0;
  };
  const s = await createSupabaseServerClient();
  const { data, error } = await s.rpc("update_lodging_reservation_price", {
    target_reservation: parsed.data,
    new_nightly_rate: amount("nightly_rate"),
    new_discount: amount("discount"),
    new_surcharge: amount("surcharge"),
    change_reason: String(form.get("reason") ?? "")
      .trim()
      .slice(0, 500),
  });
  if (error) {
    console.error("[lodging-price]", error.message);
    const message = /motivo/i.test(error.message)
      ? "Indica el motivo de la corrección (mínimo 5 caracteres)."
      : /negativo/i.test(error.message)
        ? "El total no puede quedar negativo: revisa el descuento."
        : /Solo el administrador/i.test(error.message)
          ? "La reserva ya tiene check-out: solo el administrador puede corregir su precio."
          : /Completar informacion interna/i.test(error.message)
            ? "El valor de una reserva de Booking o Airbnb se corrige en Completar información interna."
            : /anulada/i.test(error.message)
              ? "La reserva está anulada."
              : "No fue posible corregir el precio.";
    go(back, "error", message);
  }
  const result = data as {
    changed: boolean;
    total_value: number;
    balance?: number;
  } | null;
  revalidatePath("/lodging");
  revalidatePath("/lodging/reservations");
  revalidatePath(back);
  const clpFmt = (n: number) =>
    new Intl.NumberFormat("es-CL", {
      style: "currency",
      currency: "CLP",
      maximumFractionDigits: 0,
    }).format(n);
  go(
    back,
    "success",
    !result?.changed
      ? "El precio no cambió."
      : `Precio corregido. Nuevo total ${clpFmt(result.total_value)}${result.balance !== undefined ? ` · saldo ${clpFmt(result.balance)}` : ""}.`,
  );
}

export async function registerPaymentAction(form: FormData) {
  const ctx = await requirePermission("lodging.payments.manage");
  const parsed = z
    .object({
      reservation_id: uuid,
      company_id: uuid,
      business_unit_id: uuid,
      type: z.enum([
        "deposit",
        "partial",
        "total",
        "check_in",
        "check_out",
        "guarantee",
        "refund",
      ]),
      payment_method: z.enum([
        "transfer",
        "cash",
        "card",
        "booking",
        "airbnb",
        "company",
        "other",
      ]),
      amount: z.coerce.number().positive(),
      paid_at: z
        .string()
        .regex(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/,
          "Fecha y hora inválidas.",
        ),
      operation_number: z.string().trim().max(100),
      bank: z.string().trim().max(100),
      notes: z.string().trim().max(300),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success)
    go(
      `/lodging/reservations/${form.get("reservation_id")}`,
      "error",
      parsed.error.issues[0].message,
    );
  if (!allowedUnit(ctx, parsed.data.company_id, parsed.data.business_unit_id))
    go("/lodging", "error", "Unidad no autorizada.");
  const s = await createSupabaseServerClient();
  const { data: current } = await s.rpc("lodging_payment_summary", {
    target_reservation: parsed.data.reservation_id,
  });
  const balance = Number(current?.[0]?.balance ?? 0);
  if (parsed.data.type === "refund" && parsed.data.amount > Number(current?.[0]?.total_paid ?? 0))
    go(
      `/lodging/reservations/${parsed.data.reservation_id}`,
      "error",
      "La devolución no puede superar lo pagado.",
    );
  if (
    parsed.data.type !== "refund" &&
    parsed.data.amount > balance &&
    parsed.data.notes.length < 3
  )
    go(
      `/lodging/reservations/${parsed.data.reservation_id}`,
      "error",
      "Un pago superior al saldo requiere una observación.",
    );
  const { error } = await s.from("lodging_reservation_payments").insert({
    ...parsed.data,
    paid_at: santiagoLocalToUtcIso(parsed.data.paid_at),
    registered_by: ctx.user.id,
  });
  if (error)
    go(
      `/lodging/reservations/${parsed.data.reservation_id}`,
      "error",
      paymentGuardError(error),
    );
  revalidatePath("/lodging");
  go(
    `/lodging/reservations/${parsed.data.reservation_id}`,
    "success",
    "Pago registrado correctamente.",
  );
}

/** Mensajes del control de pagos de la base (lodging_payment_guard). */
function paymentGuardError(error: { code?: string; message: string }) {
  if (error.code === "P0001") {
    if (/no puede ser futura/i.test(error.message)) return "La fecha del pago no puede ser futura.";
    if (/ya fue emitido/i.test(error.message))
      return "El cierre de ese día ya fue emitido: registra el pago con la fecha de hoy.";
    if (/esta anulada/i.test(error.message)) return "La reserva está anulada: no se registran pagos nuevos.";
    if (/mismo hostal/i.test(error.message)) return "El pago debe ser del mismo hostal que la reserva.";
    if (/superar lo pagado/i.test(error.message)) return "La devolución no puede superar lo pagado.";
  }
  return "No fue posible registrar el pago.";
}

export async function voidPaymentAction(form: FormData) {
  const ctx = await requirePermission("lodging.payments.void");
  const paymentId = uuid.parse(form.get("payment_id"));
  const reservationId = uuid.parse(form.get("reservation_id"));
  const reason = text.min(3).max(300).parse(form.get("void_reason"));
  const s = await createSupabaseServerClient();
  const { data, error } = await s
    .from("lodging_reservation_payments")
    .update({
      status: "voided",
      voided_at: new Date().toISOString(),
      voided_by: ctx.user.id,
      void_reason: reason,
    })
    .eq("id", paymentId)
    .eq("status", "confirmed")
    .select("id");
  // Sin filas no se anuló nada (ya estaba anulado o no es de este hostal): no se informa éxito.
  if (error || !data?.length)
    go(
      `/lodging/reservations/${reservationId}`,
      "error",
      "No fue posible anular el pago.",
    );
  revalidatePath("/lodging");
  revalidatePath(`/lodging/reservations/${reservationId}`);
  go(
    `/lodging/reservations/${reservationId}`,
    "success",
    "Pago anulado correctamente.",
  );
}

/** Mensajes de la función de base de datos que cambia el medio de un pago ya registrado. */
function paymentMethodChangeError(error: { code?: string; message: string }) {
  if (error.code === "P0001") {
    if (/cierre de ese dia ya fue emitido/i.test(error.message))
      return "El cierre de ese día ya fue emitido: pide a administración que haga el cambio.";
    if (/cierre mensual/i.test(error.message)) return "El cierre mensual de ese mes ya está cerrado.";
    if (/ya tiene ese medio/i.test(error.message)) return "El pago ya tiene ese medio.";
    if (/pago confirmado/i.test(error.message)) return "Solo se cambia el medio de un pago confirmado.";
    if (/sin autorizacion/i.test(error.message)) return "No tienes permiso para cambiar el medio de pago.";
  }
  return "No fue posible cambiar el medio de pago.";
}

export async function changePaymentMethodAction(form: FormData) {
  await requirePermission("lodging.payments.manage");
  const parsed = z
    .object({
      payment_id: uuid,
      reservation_id: uuid,
      payment_method: z.enum(["transfer", "cash", "card", "booking", "airbnb", "company", "other"]),
      reason: text.min(3, "Indica el motivo del cambio.").max(300),
    })
    .safeParse(Object.fromEntries(form));
  const back = `/lodging/reservations/${form.get("reservation_id")}`;
  if (!parsed.success) go(back, "error", parsed.error.issues[0].message);
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("lodging_change_payment_method", {
    target_payment: parsed.data.payment_id,
    new_method: parsed.data.payment_method,
    change_reason: parsed.data.reason,
  });
  if (error) go(back, "error", paymentMethodChangeError(error));
  revalidatePath("/lodging");
  revalidatePath(back);
  go(back, "success", "Medio de pago cambiado correctamente.");
}

export async function updateImportedReservationInfoAction(form: FormData) {
  await requirePermission("lodging.reservations.manage");
  const reservationId = uuid.parse(form.get("reservation_id"));
  const guestId = uuid.parse(form.get("guest_id"));
  const guest = z
    .object({
      full_name: text.max(160),
      phone: text.max(50),
      email: z.string().trim().max(160),
      document: z.string().trim().max(80),
    })
    .parse(Object.fromEntries(form));
  const internal = z
    .object({
      guest_count: z.coerce.number().int().positive(),
      total_value: z.coerce.number().min(0),
      commission: z.coerce.number().min(0),
      estimated_arrival: z.string().trim().max(8),
      notes: z.string().trim().max(1000),
      license_plate: z.string().trim().max(30),
      company_name: z.string().trim().max(160),
    })
    .parse(Object.fromEntries(form));
  const s = await createSupabaseServerClient();
  const { data: reservation } = await s
    .from("lodging_reservations")
    .select("imported_from_ical")
    .eq("id", reservationId)
    .single();
  if (!reservation?.imported_from_ical)
    go(
      `/lodging/reservations/${reservationId}`,
      "error",
      "Esta acción es solo para reservas importadas.",
    );
  const { error: guestError } = await s
    .from("lodging_guests")
    .update({
      ...guest,
      email: guest.email || null,
      document: guest.document || null,
    })
    .eq("id", guestId);
  const { error: reservationError } = await s
    .from("lodging_reservations")
    .update({
      ...internal,
      estimated_arrival: internal.estimated_arrival || null,
      information_complete: true,
    })
    .eq("id", reservationId);
  if (guestError || reservationError)
    go(
      `/lodging/reservations/${reservationId}`,
      "error",
      "No fue posible completar la información interna.",
    );
  revalidatePath(`/lodging/reservations/${reservationId}`);
  go(
    `/lodging/reservations/${reservationId}`,
    "success",
    "Información interna actualizada correctamente.",
  );
}

export async function uploadPaymentReceiptAction(form: FormData) {
  const ctx = await requirePermission("lodging.payments.manage");
  const paymentId = uuid.parse(form.get("payment_id"));
  const reservationId = uuid.parse(form.get("reservation_id"));
  const file = form.get("receipt");
  if (!(file instanceof File) || file.size < 1 || file.size > 10_485_760)
    go(
      `/lodging/reservations/${reservationId}`,
      "error",
      "El comprobante es inválido o supera 10 MB.",
    );
  const fileBytes = new Uint8Array(await file.arrayBuffer());
  const mime = detectedMime(fileBytes.subarray(0, 16));
  if (!mime)
    go(
      `/lodging/reservations/${reservationId}`,
      "error",
      "Formato no permitido. Use PDF, JPG, PNG o WEBP.",
    );
  const s = await createSupabaseServerClient();
  const { data: payment } = await s
    .from("lodging_reservation_payments")
    .select("id,company_id,business_unit_id,reservation_id,amount")
    .eq("id", paymentId)
    .eq("reservation_id", reservationId)
    .maybeSingle();
  if (
    !payment ||
    !allowedUnit(ctx, payment.company_id, payment.business_unit_id)
  )
    go(
      `/lodging/reservations/${reservationId}`,
      "error",
      "Pago no autorizado.",
    );

  const ext = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  }[mime];
  const internal = `${crypto.randomUUID()}.${ext}`;
  const path = `${payment.company_id}/${payment.business_unit_id}/${paymentId}/${internal}`;
  // Un doble clic en "Adjuntar" manda el formulario dos o tres veces: si el
  // mismo archivo ya se registró para este pago hace instantes, se da por
  // subido en vez de duplicarlo.
  const { data: justUploaded } = await s
    .from("lodging_payment_receipts")
    .select("id")
    .eq("payment_id", paymentId)
    .eq("original_name", file.name)
    .eq("size_bytes", file.size)
    .is("deleted_at", null)
    .gte("created_at", new Date(Date.now() - 30_000).toISOString())
    .limit(1);
  if (justUploaded?.length)
    go(
      `/lodging/reservations/${reservationId}`,
      "success",
      "Comprobante adjuntado correctamente.",
    );
  const { error: uploadError } = await s.storage
    .from("lodging-payment-receipts")
    .upload(path, file, { contentType: mime, upsert: false });
  if (uploadError)
    go(
      `/lodging/reservations/${reservationId}`,
      "error",
      "No fue posible subir el comprobante.",
    );
  const { data: receipt, error } = await s
    .from("lodging_payment_receipts")
    .insert({
      company_id: payment.company_id,
      business_unit_id: payment.business_unit_id,
      payment_id: paymentId,
      original_name: file.name,
      internal_name: internal,
      private_path: path,
      mime_type: mime,
      size_bytes: file.size,
      uploaded_by: ctx.user.id,
    })
    .select("id")
    .single();
  if (error || !receipt) {
    await s.storage.from("lodging-payment-receipts").remove([path]);
    go(
      `/lodging/reservations/${reservationId}`,
      "error",
      "No fue posible registrar el comprobante.",
    );
  }
  after(() =>
    reviewAndSavePaymentReceipt({
      receiptId: receipt.id,
      bytes: fileBytes,
      mimeType: mime,
      expectedAmount: Number(payment.amount),
    }),
  );
  revalidatePath("/lodging");
  revalidatePath(`/lodging/reservations/${reservationId}`);
  go(
    `/lodging/reservations/${reservationId}`,
    "success",
    "Comprobante adjuntado correctamente.",
  );
}

export async function removePaymentReceiptAction(form: FormData) {
  await requirePermission("lodging.payments.manage");
  const receiptId = uuid.safeParse(form.get("receipt_id"));
  const reservationId = uuid.safeParse(form.get("reservation_id"));
  if (!receiptId.success || !reservationId.success)
    go("/lodging", "error", "Comprobante inválido.");
  const back = `/lodging/reservations/${reservationId.data}`;
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("remove_lodging_payment_receipt", {
    target_receipt: receiptId.data,
  });
  if (error)
    go(
      back,
      "error",
      error.code === "P0001"
        ? error.message
        : "No fue posible eliminar el comprobante.",
    );
  revalidatePath("/lodging");
  revalidatePath(back);
  go(back, "success", "Comprobante eliminado.");
}
export async function openPaymentReceiptAction(form: FormData) {
  await requirePermission("lodging.reservations.view");
  const path = text.parse(form.get("path"));
  if (path.includes("..")) redirect("/lodging");
  const s = await createSupabaseServerClient();
  const { data: receipt } = await s
    .from("lodging_payment_receipts")
    .select("id")
    .eq("private_path", path)
    .is("deleted_at", null)
    .maybeSingle();
  if (!receipt) redirect("/lodging");
  const { data } = await s.storage
    .from("lodging-payment-receipts")
    .createSignedUrl(path, 300);
  redirect(data?.signedUrl ?? "/lodging");
}

/**
 * Check-in transaccional (lodging_check_in): exige que la habitación esté
 * inspeccionada; quien tenga lodging.checkin.override puede forzarlo con motivo,
 * que queda en audit_logs.
 */
export async function checkInAction(form: FormData) {
  await requirePermission("lodging.reservations.manage");
  const id = uuid.parse(form.get("reservation_id"));
  const override = String(form.get("override_reason") ?? "").trim();
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("lodging_check_in", {
    target_reservation: id,
    override_reason: override || null,
  });
  if (error) {
    const message = /no ha sido liberada/i.test(error.message)
      ? "Esta habitación todavía no ha sido liberada por inspección."
      : /forzar/i.test(error.message)
        ? "No tienes autorización para forzar el check-in."
        : /motivo/i.test(error.message)
          ? "Indica el motivo del check-in forzado (mínimo 5 caracteres)."
          : /entre la fecha de llegada/i.test(error.message)
            ? "El check-in se hace entre la fecha de llegada y la de salida."
            : "No fue posible realizar el check-in.";
    go(`/lodging/reservations/${id}`, "error", message);
  }
  revalidatePath("/lodging");
  go(
    `/lodging/reservations/${id}`,
    "success",
    override
      ? "Check-in forzado registrado en auditoría."
      : "Check-in realizado correctamente.",
  );
}

/** Check-out transaccional (lodging_check_out): valida saldo y deja la habitación sucia con tarea de aseo. */
export async function checkOutAction(form: FormData) {
  await requirePermission("lodging.reservations.manage");
  const id = uuid.parse(form.get("reservation_id"));
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("lodging_check_out", {
    target_reservation: id,
  });
  if (error)
    go(
      `/lodging/reservations/${id}`,
      "error",
      /saldo pendiente/i.test(error.message)
        ? "No se puede realizar el check-out con saldo pendiente."
        : "No fue posible realizar el check-out.",
    );
  revalidatePath("/lodging");
  go(
    `/lodging/reservations/${id}`,
    "success",
    "Check-out realizado. La habitación quedó pendiente de aseo.",
  );
}

/**
 * Mueve una reserva a otra habitación (arrastrar en el calendario). Si la habitación destino ya tiene otra reserva
 * en esas noches, la base la rechaza con `overlap: true` para que la pantalla pregunte; con `allowOverlap` la
 * reserva se mueve igual y queda como simultánea (sobre-reserva).
 */
export async function reassignReservationRoomAction(
  reservationId: string,
  roomId: string,
  allowOverlap = false,
) {
  await requirePermission("lodging.reservations.manage");
  const parsedReservationId = uuid.safeParse(reservationId);
  const parsedRoomId = uuid.safeParse(roomId);
  if (!parsedReservationId.success || !parsedRoomId.success)
    return { ok: false as const, message: "Datos inválidos.", overlap: false };
  const s = await createSupabaseServerClient();
  const { data, error } = await s.rpc("move_lodging_reservation", {
    target_reservation: parsedReservationId.data,
    target_room: parsedRoomId.data,
    allow_overlap: allowOverlap,
  });
  if (error) {
    if (/sobre-reserva/i.test(error.message))
      return {
        ok: false as const,
        overlap: true,
        message: "La habitación ya tiene una reserva en esas fechas.",
      };
    const conflict =
      error.code === "23P01" ||
      /conflict|exclusion|ya esta reservada/i.test(error.message);
    return {
      ok: false as const,
      overlap: false,
      message: conflict
        ? "La habitación ya está reservada en esas fechas."
        : /cantidad de huespedes/i.test(error.message)
          ? "La habitación no admite esa cantidad de huéspedes."
          : /ya no se puede cambiar/i.test(error.message)
            ? "La reserva ya no se puede cambiar de habitación."
            : /habitacion no valida/i.test(error.message)
              ? "Habitación no válida para esta reserva."
              : "No fue posible mover la reserva.",
    };
  }
  revalidatePath("/lodging");
  return { ok: true as const, overbooked: data === "overbooked" };
}

// La anulación de una reserva importada por iCal (y la regla de que solo
// el administrador toca las de días anteriores) se impone en PostgreSQL:
// remove_lodging_imported_reservation() revisa permisos, fecha y pagos. Sus
// excepciones ya vienen en español pensadas para mostrarse tal cual.
export async function removeImportedReservationAction(form: FormData) {
  await requirePermission("lodging.reservations.manage");
  const parsed = uuid.safeParse(form.get("reservation_id"));
  if (!parsed.success) go("/lodging", "error", "Reserva inválida.");
  const back = `/lodging/reservations/${parsed.data}`;
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("remove_lodging_imported_reservation", {
    target_reservation: parsed.data,
  });
  if (error)
    go(
      back,
      "error",
      error.code === "P0001"
        ? error.message
        : "No fue posible eliminar la reserva.",
    );
  revalidatePath("/lodging");
  go("/lodging", "success", "Reserva eliminada.");
}

function cancellationError(error: { code?: string; message: string }) {
  console.error("[lodging-cancel]", error.message);
  if (error.code === "P0001") {
    if (/motivo de la anulacion/i.test(error.message))
      return "Indica el motivo de la anulación (mínimo 5 caracteres).";
    if (/motivo del rechazo/i.test(error.message))
      return "Indica el motivo del rechazo.";
    if (/pendiente/i.test(error.message))
      return "Ya hay una solicitud de anulación pendiente para esta reserva.";
    if (/ya fue resuelta/i.test(error.message))
      return "Esta solicitud ya fue resuelta.";
    if (/ya no se puede anular/i.test(error.message))
      return "La reserva ya no se puede anular (tiene check-in, check-out o ya está anulada).";
    if (/plataforma/i.test(error.message))
      return "Las reservas de Booking o Airbnb se anulan en la plataforma.";
    if (/autorizacion/i.test(error.message))
      return "No tienes autorización para esta acción.";
    if (/que hacer con los pagos/i.test(error.message))
      return "La reserva tiene pagos: indica qué hacer con ellos.";
    if (/destino no es valida/i.test(error.message))
      return "Elige una reserva vigente de destino para trasladar los pagos.";
    if (/no tiene pagos por resolver/i.test(error.message))
      return "La reserva no tiene pagos por resolver.";
    if (/ya quedaron retenidos/i.test(error.message))
      return "Los pagos ya quedaron retenidos.";
    if (/Indica una nota/i.test(error.message))
      return "Indica una nota (mínimo 3 caracteres).";
  }
  return "No fue posible completar la anulación.";
}

/**
 * Anular una reserva: si empieza hoy o después se anula de inmediato; si
 * empezó en un día anterior queda pendiente de aprobación del administrador
 * o superior (quien ya puede aprobar la anula directo). La base decide según
 * fechas y permisos y registra todo.
 */
export async function requestReservationCancellationAction(form: FormData) {
  const parsed = uuid.safeParse(form.get("reservation_id"));
  if (!parsed.success) go("/lodging", "error", "Reserva inválida.");
  const back = `/lodging/reservations/${parsed.data}`;
  const reason = String(form.get("reason") ?? "")
    .trim()
    .slice(0, 500);
  const payments = cancelledPaymentsDecision(form);
  const s = await createSupabaseServerClient();
  const { data, error } = await s.rpc("lodging_reservation_cancel_request", {
    target_reservation: parsed.data,
    cancel_reason: reason,
    ...payments,
  });
  if (error) go(back, "error", cancellationError(error));
  const applied = Boolean((data as { applied?: boolean } | null)?.applied);
  if (!applied) await dispatchApprovalEmails().catch(() => {});
  revalidatePath("/lodging");
  revalidatePath("/lodging/reservations");
  revalidatePath(back);
  go(
    back,
    "success",
    applied
      ? "Reserva anulada. Queda registrada en la auditoría."
      : "La solicitud de anulación se envió al administrador para su aprobación.",
  );
}

/** Qué hacer con los pagos de la reserva anulada; la base valida la acción, el destino y los permisos. */
function cancelledPaymentsDecision(form: FormData) {
  const action = z.enum(["void", "refund", "move", "retain"]).safeParse(form.get("payments_action"));
  const moveTo = uuid.safeParse(form.get("payments_move_to"));
  return {
    payments_action: action.success ? action.data : undefined,
    payments_move_to: action.success && action.data === "move" && moveTo.success ? moveTo.data : undefined,
  };
}

/** Resolver los pagos que quedaron en una reserva ya anulada. */
export async function settleCancelledPaymentsAction(form: FormData) {
  const parsed = uuid.safeParse(form.get("reservation_id"));
  if (!parsed.success) go("/lodging", "error", "Reserva inválida.");
  const back = `/lodging/reservations/${parsed.data}`;
  const payments = cancelledPaymentsDecision(form);
  if (!payments.payments_action) go(back, "error", "Indica qué hacer con los pagos.");
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("lodging_cancelled_payments_settle", {
    target_reservation: parsed.data,
    payments_action: payments.payments_action!,
    payments_move_to: payments.payments_move_to,
    note: String(form.get("note") ?? "").trim().slice(0, 300),
  });
  if (error) go(back, "error", cancellationError(error));
  revalidatePath("/lodging");
  revalidatePath(back);
  if (payments.payments_move_to) revalidatePath(`/lodging/reservations/${payments.payments_move_to}`);
  go(back, "success", "Pagos resueltos. Queda registrado en la auditoría.");
}

export async function markNoShowAction(form: FormData) {
  const parsed = uuid.safeParse(form.get("reservation_id"));
  if (!parsed.success) go("/lodging", "error", "Reserva inválida.");
  const back = `/lodging/reservations/${parsed.data}`;
  const note = String(form.get("note") ?? "")
    .trim()
    .slice(0, 300);
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("lodging_mark_no_show", {
    target_reservation: parsed.data,
    note,
  });
  if (error)
    go(
      back,
      "error",
      /autoriz/i.test(error.message)
        ? "No tienes autorización para esta acción."
        : error.message,
    );
  revalidatePath("/lodging");
  revalidatePath("/lodging/reservations");
  revalidatePath("/lodging/reports");
  revalidatePath(back);
  go(
    back,
    "success",
    "No-show registrado: la reserva quedó anulada y la habitación libre.",
  );
}

export async function unmarkNoShowAction(form: FormData) {
  const parsed = uuid.safeParse(form.get("reservation_id"));
  if (!parsed.success) go("/lodging", "error", "Reserva inválida.");
  const back = `/lodging/reservations/${parsed.data}`;
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("lodging_unmark_no_show", {
    target_reservation: parsed.data,
  });
  if (error)
    go(
      back,
      "error",
      /autoriz/i.test(error.message)
        ? "No tienes autorización para esta acción."
        : error.message,
    );
  revalidatePath("/lodging");
  revalidatePath("/lodging/reports");
  revalidatePath(back);
  go(back, "success", "Marca quitada: la reserva queda como una anulación normal.");
}

export async function decideReservationCancellationAction(form: FormData) {
  const request = uuid.safeParse(form.get("request_id"));
  const reservation = uuid.safeParse(form.get("reservation_id"));
  if (!request.success || !reservation.success)
    go("/lodging", "error", "Solicitud inválida.");
  const back = `/lodging/reservations/${reservation.data}`;
  const approve = form.get("decision") === "approve";
  const payments = approve ? cancelledPaymentsDecision(form) : {};
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("lodging_reservation_cancel_decide", {
    target_request: request.data,
    approve,
    notes: String(form.get("notes") ?? "")
      .trim()
      .slice(0, 500),
    ...payments,
  });
  if (error) go(back, "error", cancellationError(error));
  revalidatePath("/lodging");
  revalidatePath("/lodging/reservations");
  revalidatePath(back);
  go(
    back,
    "success",
    approve
      ? "Anulación aprobada: la reserva quedó anulada."
      : "Anulación rechazada: la reserva sigue vigente.",
  );
}

/** Activa o desactiva el circuito de aseo e inspección del hostal seleccionado. */
export async function setHousekeepingAction(form: FormData) {
  const ctx = await requirePermission("lodging.operations.configure");
  const unitId = uuid.safeParse(form.get("unit_id"));
  if (!unitId.success || !ctx.units.some((u) => u.id === unitId.data))
    go("/lodging/settings", "error", "Hostal no autorizado.");
  const enabled = form.get("enabled") === "true";
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("lodging_ops_set_housekeeping", {
    target_unit: unitId.data,
    enabled,
  });
  if (error) {
    console.error("[lodging-housekeeping]", error.message);
    go(
      "/lodging/settings",
      "error",
      "No fue posible cambiar el circuito de aseo.",
    );
  }
  revalidatePath("/lodging", "layout");
  revalidatePath("/ops", "layout");
  go(
    "/lodging/settings",
    "success",
    enabled
      ? "Aseo e inspección activados: el check-out deja la habitación pendiente de aseo y el check-in exige inspección."
      : "Aseo e inspección desactivados: el check-in ya no espera la inspección.",
  );
}

export async function saveIcalConfigAction(form: FormData) {
  const ctx = await requirePermission("lodging.ical.configure");
  const parsed = z
    .object({
      company_id: uuid,
      business_unit_id: uuid,
      room_id: uuid,
      provider: z.enum(["booking", "airbnb", "other"]),
      name: text.max(100),
      import_url: z.string().url(),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) go("/lodging/ical", "error", "Configuración inválida.");
  if (!allowedUnit(ctx, parsed.data.company_id, parsed.data.business_unit_id))
    go("/lodging/ical", "error", "Unidad no autorizada.");
  try {
    await assertSafeIcalUrl(parsed.data.import_url);
    parseIcal(await fetchIcal(parsed.data.import_url));
  } catch {
    go(
      "/lodging/ical",
      "error",
      "El calendario no es válido o no es accesible.",
    );
  }
  const s = await createSupabaseServerClient();
  const { error } = await s.from("lodging_ical_configs").insert(parsed.data);
  if (error)
    go("/lodging/ical", "error", "No fue posible guardar el calendario.");
  revalidatePath("/lodging/ical");
  go("/lodging/ical", "success", "Calendario configurado correctamente.");
}

export async function deleteIcalConfigAction(form: FormData) {
  await requirePermission("lodging.ical.configure");
  const parsed = uuid.safeParse(form.get("id"));
  if (!parsed.success) go("/lodging/ical", "error", "Calendario inválido.");
  const s = await createSupabaseServerClient();
  const { error } = await s.rpc("delete_lodging_ical_config", {
    target_config: parsed.data,
  });
  if (error)
    go("/lodging/ical", "error", "No fue posible eliminar el calendario.");
  revalidatePath("/lodging/ical");
  go("/lodging/ical", "success", "Calendario eliminado.");
}

export async function synchronizeCalendars(unitId: string) {
  const ctx = await requirePermission("lodging.ical.sync");
  if (!ctx.units.some((u) => u.id === unitId)) return { ok: false as const };
  try {
    await synchronizeUnit(unitId);
    revalidatePath("/lodging");
    return { ok: true as const, at: new Date().toISOString() };
  } catch (e) {
    console.error(
      "Fallo de sincronización iCal",
      e instanceof Error ? e.message : "Error",
    );
    return { ok: false as const };
  }
}

export async function synchronizeUnit(unitId?: string) {
  const db = createSupabaseAdminClient();
  let query = db.from("lodging_ical_configs").select("*").eq("active", true);
  if (unitId) query = query.eq("business_unit_id", unitId);
  const { data: configs, error } = await query;
  if (error) throw error;
  for (const config of configs ?? []) {
    const started = new Date().toISOString();
    const staleLock = new Date(Date.now() - 10 * 60_000).toISOString();
    const { data: claimed } = await db
      .from("lodging_ical_configs")
      .update({ sync_locked_at: started })
      .eq("id", config.id)
      .or(`sync_locked_at.is.null,sync_locked_at.lt.${staleLock}`)
      .select("id")
      .maybeSingle();
    if (!claimed) continue;
    let read = 0,
      created = 0,
      updated = 0,
      conflicts = 0;
    try {
      const ics = await fetchIcal(config.import_url);
      const events = parseIcal(ics);
      read = events.length;
      const seen: string[] = [];
      for (const event of events) {
        seen.push(`${event.uid}|${event.recurrenceId}`);
        const hash = await crypto.subtle
          .digest("SHA-256", new TextEncoder().encode(JSON.stringify(event)))
          .then((x) => Buffer.from(x).toString("hex"));
        const { data: existing } = await db
          .from("lodging_ical_events")
          .select("id,reservation_id,raw_hash")
          .eq("config_id", config.id)
          .eq("uid", event.uid)
          .eq("recurrence_id", event.recurrenceId)
          .maybeSingle();
        if (event.status === "CANCELLED" && existing?.reservation_id) {
          await db
            .from("lodging_reservations")
            .update({
              status: "cancelled",
              cancelled_at: new Date().toISOString(),
            })
            .eq("id", existing.reservation_id);
        } else if (existing) {
          if (existing.raw_hash !== hash) {
            const { error: updateError } = await db
              .from("lodging_reservations")
              .update({
                check_in: event.start,
                check_out: event.end,
                raw_summary: event.summary,
              })
              .eq("id", existing.reservation_id);
            if (updateError) {
              conflicts++;
              await db
                .from("lodging_reservations")
                .update({ status: "conflict" })
                .eq("id", existing.reservation_id);
            }
            updated++;
          }
        } else {
          const origin = config.provider;
          const { data: importedGuest, error: guestError } = await db
            .from("lodging_guests")
            .insert({
              company_id: config.company_id,
              business_unit_id: config.business_unit_id,
              full_name: `Reserva ${origin === "booking" ? "Booking" : origin === "airbnb" ? "Airbnb" : "externa"} — información pendiente`,
              phone: "Pendiente",
            })
            .select("id")
            .single();
          if (guestError) throw guestError;
          const reservation = {
            company_id: config.company_id,
            business_unit_id: config.business_unit_id,
            room_id: config.room_id,
            guest_id: importedGuest.id,
            origin,
            status: "confirmed",
            check_in: event.start,
            check_out: event.end,
            guest_count: 1,
            nightly_rate: 0,
            total_value: 0,
            external_uid: event.uid,
            external_calendar_id: config.id,
            external_source: origin,
            imported_from_ical: true,
            raw_summary: event.summary,
            information_complete: false,
          };
          let { data: r, error: insertError } = await db
            .from("lodging_reservations")
            .insert(reservation)
            .select("id")
            .single();
          if (insertError) {
            conflicts++;
            ({ data: r, error: insertError } = await db
              .from("lodging_reservations")
              .insert({ ...reservation, status: "conflict" })
              .select("id")
              .single());
          }
          if (insertError) throw insertError;
          await db.from("lodging_ical_events").insert({
            config_id: config.id,
            room_id: config.room_id,
            uid: event.uid,
            recurrence_id: event.recurrenceId,
            starts_on: event.start,
            ends_on: event.end,
            summary: event.summary,
            status: event.status,
            raw_hash: hash,
            reservation_id: r!.id,
            last_seen_at: new Date().toISOString(),
          });
          created++;
          continue;
        }
        await db
          .from("lodging_ical_events")
          .update({
            starts_on: event.start,
            ends_on: event.end,
            summary: event.summary,
            status: event.status,
            raw_hash: hash,
            last_seen_at: new Date().toISOString(),
            missing_since: null,
          })
          .eq("config_id", config.id)
          .eq("uid", event.uid)
          .eq("recurrence_id", event.recurrenceId);
      }
      // Booking/Airbnb dejan de listar en el feed las estadías que ya
      // terminaron (no las marcan CANCELLED, simplemente ya no aparecen).
      // Si reconciliáramos contra todo el historial, una estadía ya
      // completada se vería "ausente" y terminaría cancelada sola. Por eso
      // el pasado queda congelado: solo se reconcilian eventos cuya salida
      // es hoy o después — una estadía vigente sí puede haber sido
      // cancelada de verdad por el huésped.
      const reconciliationCutoff = new Date().toISOString().slice(0, 10);
      const { data: known } = await db
        .from("lodging_ical_events")
        .select("id,uid,recurrence_id,missing_since,reservation_id")
        .eq("config_id", config.id)
        .gte("ends_on", reconciliationCutoff);
      for (const item of known ?? []) {
        if (seen.includes(`${item.uid}|${item.recurrence_id}`)) continue;
        if (item.missing_since) {
          // Booking/Airbnb normalmente eliminan el evento del feed en vez de
          // marcarlo CANCELLED, así que dos sincronizaciones consecutivas
          // sin verlo (protegiendo contra un fetch fallido puntual)
          // confirman la cancelación.
          if (item.reservation_id) {
            const { error: cancelError } = await db
              .from("lodging_reservations")
              .update({
                status: "cancelled",
                cancelled_at: new Date().toISOString(),
              })
              .eq("id", item.reservation_id)
              .neq("status", "cancelled");
            if (!cancelError) updated++;
          }
          await db
            .from("lodging_ical_events")
            .update({ status: "CANCELLED" })
            .eq("id", item.id);
        } else {
          await db
            .from("lodging_ical_events")
            .update({ missing_since: new Date().toISOString() })
            .eq("id", item.id);
        }
      }
      await db
        .from("lodging_ical_configs")
        .update({
          last_sync_at: new Date().toISOString(),
          last_result: "ok",
          last_error: null,
          consecutive_failures: 0,
          sync_locked_at: null,
        })
        .eq("id", config.id);
      await db.from("lodging_sync_logs").insert({
        company_id: config.company_id,
        business_unit_id: config.business_unit_id,
        config_id: config.id,
        started_at: started,
        finished_at: new Date().toISOString(),
        result: "ok",
        events_read: read,
        events_created: created,
        events_updated: updated,
        conflicts_detected: conflicts,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message.slice(0, 500) : "Error";
      await db
        .from("lodging_ical_configs")
        .update({
          last_sync_at: new Date().toISOString(),
          last_result: "error",
          last_error: message,
          consecutive_failures: (config.consecutive_failures ?? 0) + 1,
          sync_locked_at: null,
        })
        .eq("id", config.id);
      await db.from("lodging_sync_logs").insert({
        company_id: config.company_id,
        business_unit_id: config.business_unit_id,
        config_id: config.id,
        started_at: started,
        finished_at: new Date().toISOString(),
        result: "error",
        error_message: message,
      });
    }
  }
  // El correo es un efecto secundario del sync: si Resend falla, las
  // reservas importadas ya quedaron guardadas y visibles en el ERP igual.
  // El cron dispatch-approval-emails es el respaldo si esto no llega a correr.
  await dispatchApprovalEmails().catch(() => {});
}
