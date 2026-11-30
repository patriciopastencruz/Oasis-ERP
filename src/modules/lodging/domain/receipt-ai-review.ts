export type ReceiptAiStatus =
  "pending" | "matched" | "mismatch" | "unreadable" | "error";

/** Diferencia máxima (CLP) aceptada entre el pago y el monto leído. */
export const RECEIPT_AMOUNT_TOLERANCE = 50;

export type ReceiptAiReview = {
  status: ReceiptAiStatus;
  detectedAmount: number | null;
  detectedDate: string | null;
  /** HH:MM que muestra el comprobante; "" si no muestra hora; null si no se pudo leer. */
  detectedTime: string | null;
  operationNumber: string | null;
  confidence: number | null;
  notes: string;
  model: string | null;
  reviewedAt: string | null;
};

export function classifyReceiptAmount(input: {
  expectedAmount: number;
  detectedAmount: number | null;
  confidence: number;
  legible: boolean;
}): ReceiptAiStatus {
  if (
    !input.legible ||
    input.detectedAmount === null ||
    input.confidence < 0.65
  )
    return "unreadable";
  return Math.abs(input.expectedAmount - input.detectedAmount) <=
    RECEIPT_AMOUNT_TOLERANCE
    ? "matched"
    : "mismatch";
}

export type ReceiptReviewRow = {
  id: string;
  deleted_at: string | null;
  ai_review_status: ReceiptAiStatus;
  ai_detected_amount: number | string | null;
  ai_confidence: number | string | null;
  ai_notes: string | null;
  /** Huella del archivo: dos pagos con la misma huella usan el mismo comprobante. */
  file_sha256?: string | null;
};

export type ReceiptPaymentRow = {
  amount: number | string;
  type: string;
  status: string;
  /** Sin el medio no se puede saber si falta comprobante (Airbnb no tiene); si no viene, no se exige. */
  payment_method?: string | null;
  lodging_payment_receipts: ReceiptReviewRow[] | ReceiptReviewRow | null;
};

export type ReservationReceiptStatus = ReceiptAiStatus | "missing";

type PaymentReviewResult = {
  status: ReceiptAiStatus;
  paymentAmount: number;
  detectedAmount: number | null;
  receiptCount: number;
  ai_notes: string | null;
  /** Si el comprobante respalda varios pagos: lo que suman todos ellos. */
  sharedTotal: number | null;
};

// Un pago puede respaldarse con varios comprobantes (por ejemplo, una parte
// con tarjeta y otra por transferencia). El monto se valida sumando los
// montos leídos de todos los comprobantes del pago, no uno por uno.
//
// Y un mismo comprobante puede respaldar varios pagos (una transferencia o un
// voucher que cubre dos habitaciones). Entonces el monto leído se reparte
// entre esos pagos en proporción a lo que cada uno registró: si los pagos
// suman lo que dice el comprobante, cada uno coincide; si no suman, ninguno.
function reviewPayment(
  paymentAmount: number,
  receipts: ReceiptReviewRow[],
  shareTotals: Map<string, number>,
): PaymentReviewResult {
  const notes =
    receipts
      .map((receipt) => receipt.ai_notes?.trim())
      .filter(Boolean)
      .join(" | ") || null;
  const blocking = (["unreadable", "error", "pending"] as const).find(
    (candidate) =>
      receipts.some((receipt) => receipt.ai_review_status === candidate),
  );
  const amounts = receipts.map((receipt) =>
    receipt.ai_detected_amount === null
      ? null
      : Number(receipt.ai_detected_amount),
  );
  const complete = amounts.every((amount) => amount !== null);
  const detectedAmount = complete
    ? amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0)
    : null;
  let sharedTotal: number | null = null;
  const attributed = complete
    ? receipts.reduce((sum, receipt, index) => {
        const amount = amounts[index] ?? 0;
        const groupTotal = receipt.file_sha256 ? shareTotals.get(receipt.file_sha256) : undefined;
        if (!groupTotal || groupTotal <= paymentAmount) return sum + amount;
        sharedTotal = Math.max(sharedTotal ?? 0, groupTotal);
        return sum + amount * (paymentAmount / groupTotal);
      }, 0)
    : null;
  const status: ReceiptAiStatus =
    blocking ??
    (attributed === null
      ? "unreadable"
      : Math.abs(paymentAmount - attributed) <= RECEIPT_AMOUNT_TOLERANCE
        ? "matched"
        : "mismatch");
  return {
    status,
    paymentAmount,
    detectedAmount: blocking ? null : detectedAmount,
    receiptCount: receipts.length,
    ai_notes: notes,
    sharedTotal,
  };
}

const receiptsOf = (payment: ReceiptPaymentRow) =>
  (Array.isArray(payment.lodging_payment_receipts)
    ? payment.lodging_payment_receipts
    : payment.lodging_payment_receipts
      ? [payment.lodging_payment_receipts]
      : []
  ).filter((receipt) => !receipt.deleted_at);

/**
 * `sharedTotals`: por huella de archivo, lo que suman los pagos confirmados del hostal que usan ese comprobante
 * (incluye los de otras reservas). Sin él, solo se consideran los pagos de la lista recibida.
 */
export function summarizeReceiptReviews(
  payments: ReceiptPaymentRow[],
  sharedTotals: Record<string, number> = {},
) {
  // Solo los pagos confirmados: los anulados, devueltos o pendientes no se respaldan.
  const confirmed = payments.filter((payment) => payment.status === "confirmed");
  // Un cobro confirmado sin comprobante (salvo Airbnb, que no tiene) impide decir que todo coincide.
  const unbacked = confirmed.filter(
    (payment) =>
      payment.type !== "refund" &&
      payment.payment_method != null &&
      payment.payment_method !== "airbnb" &&
      receiptsOf(payment).length === 0,
  ).length;
  const shareTotals = new Map<string, number>(Object.entries(sharedTotals));
  const local = new Map<string, number>();
  for (const payment of confirmed) {
    const hashes = new Set(receiptsOf(payment).map((receipt) => receipt.file_sha256).filter((hash): hash is string => !!hash));
    for (const hash of hashes) local.set(hash, (local.get(hash) ?? 0) + Number(payment.amount));
  }
  for (const [hash, total] of local) shareTotals.set(hash, Math.max(total, shareTotals.get(hash) ?? 0));
  const results = confirmed
    .map((payment) => reviewPayment(Number(payment.amount), receiptsOf(payment), shareTotals))
    .filter((result) => result.receiptCount > 0);

  if (!results.length)
    return {
      status: "missing" as const,
      receiptCount: 0,
      issue: null,
    };

  const priority: ReceiptAiStatus[] = [
    "mismatch",
    "unreadable",
    "error",
    "pending",
    "matched",
  ];
  const status = priority.find((candidate) =>
    results.some((result) => result.status === candidate),
  )!;
  const issue = results.find((result) => result.status === status) ?? null;

  return {
    status: status === "matched" && unbacked > 0 ? ("missing" as const) : status,
    receiptCount: results.reduce((sum, result) => sum + result.receiptCount, 0),
    issue,
  };
}
