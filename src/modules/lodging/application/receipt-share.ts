import type { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ReceiptPaymentRow } from "../domain/receipt-ai-review";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/** Huellas de los archivos de comprobante de los pagos confirmados de las reservas dadas. */
export function receiptHashes(reservations: { lodging_reservation_payments?: unknown }[]) {
  const hashes = new Set<string>();
  for (const reservation of reservations)
    for (const payment of (reservation.lodging_reservation_payments ?? []) as ReceiptPaymentRow[]) {
      if (payment.status !== "confirmed") continue;
      const receipts = payment.lodging_payment_receipts;
      for (const receipt of Array.isArray(receipts) ? receipts : receipts ? [receipts] : [])
        if (!receipt.deleted_at && receipt.file_sha256) hashes.add(receipt.file_sha256);
    }
  return [...hashes];
}

/**
 * Cuánto suman los pagos confirmados del hostal que usan cada comprobante (incluso los de otras reservas).
 * Si la consulta falla, se valida solo con los pagos de la lista: nunca se bloquea la pantalla por esto.
 */
export async function loadSharedReceiptTotals(supabase: Supabase, unitId: string, hashes: string[]) {
  if (!hashes.length) return {} as Record<string, number>;
  const { data, error } = await supabase.rpc("lodging_receipt_share_totals", { target_unit: unitId, hashes });
  if (error) {
    console.error("No fue posible sumar los pagos que comparten comprobante", { code: error.code });
    return {} as Record<string, number>;
  }
  return Object.fromEntries(
    ((data ?? []) as { file_sha256: string; total: number | string }[]).map((row) => [row.file_sha256, Number(row.total)]),
  );
}
