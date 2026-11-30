import { describe, expect, it } from "vitest";
import {
  classifyReceiptAmount,
  summarizeReceiptReviews,
  type ReceiptPaymentRow,
} from "./receipt-ai-review";

describe("revisión IA de comprobantes", () => {
  it("compara el monto leído con el pago sin dejar que la IA apruebe el pago", () => {
    expect(
      classifyReceiptAmount({
        expectedAmount: 50_000,
        detectedAmount: 50_000,
        confidence: 0.98,
        legible: true,
      }),
    ).toBe("matched");
    expect(
      classifyReceiptAmount({
        expectedAmount: 50_000,
        detectedAmount: 45_000,
        confidence: 0.98,
        legible: true,
      }),
    ).toBe("mismatch");
  });

  it("envía a revisión manual los montos poco confiables o ilegibles", () => {
    expect(
      classifyReceiptAmount({
        expectedAmount: 50_000,
        detectedAmount: 50_000,
        confidence: 0.5,
        legible: true,
      }),
    ).toBe("unreadable");
    expect(
      classifyReceiptAmount({
        expectedAmount: 50_000,
        detectedAmount: null,
        confidence: 0,
        legible: false,
      }),
    ).toBe("unreadable");
  });

  it("suma los comprobantes de un mismo pago antes de compararlo", () => {
    const receipt = (id: string, amount: number) => ({
      id,
      deleted_at: null,
      ai_review_status: "mismatch" as const,
      ai_detected_amount: amount,
      ai_confidence: 0.95,
      ai_notes: null,
    });
    const split = (total: number): ReceiptPaymentRow[] => [
      {
        amount: total,
        type: "total",
        status: "confirmed",
        lodging_payment_receipts: [receipt("a", 50_793), receipt("b", 50_000)],
      },
    ];
    expect(summarizeReceiptReviews(split(100_793))).toMatchObject({
      status: "matched",
      receiptCount: 2,
      issue: { paymentAmount: 100_793, detectedAmount: 100_793, receiptCount: 2 },
    });
    // Diferencias de hasta $50 (redondeos, comisiones menores) se aceptan.
    expect(summarizeReceiptReviews(split(100_791)).status).toBe("matched");
    expect(summarizeReceiptReviews(split(100_843)).status).toBe("matched");
    expect(summarizeReceiptReviews(split(100_844)).status).toBe("mismatch");
    expect(summarizeReceiptReviews(split(100_000))).toMatchObject({
      status: "mismatch",
      issue: { paymentAmount: 100_000, detectedAmount: 100_793 },
    });
  });

  it("no da por válida la suma si algún comprobante sigue pendiente o es ilegible", () => {
    const payments: ReceiptPaymentRow[] = [
      {
        amount: 100_000,
        type: "total",
        status: "confirmed",
        lodging_payment_receipts: [
          {
            id: "a",
            deleted_at: null,
            ai_review_status: "matched",
            ai_detected_amount: 100_000,
            ai_confidence: 0.9,
            ai_notes: null,
          },
          {
            id: "b",
            deleted_at: null,
            ai_review_status: "pending",
            ai_detected_amount: null,
            ai_confidence: null,
            ai_notes: null,
          },
        ],
      },
    ];
    expect(summarizeReceiptReviews(payments).status).toBe("pending");
  });

  it("prioriza diferencias y omite comprobantes eliminados o pagos anulados", () => {
    const payments: ReceiptPaymentRow[] = [
      {
        amount: 50_000,
        type: "partial",
        status: "confirmed",
        lodging_payment_receipts: [
          {
            id: "matched",
            deleted_at: null,
            ai_review_status: "matched",
            ai_detected_amount: 50_000,
            ai_confidence: 0.98,
            ai_notes: null,
          },
        ],
      },
      {
        amount: 50_000,
        type: "partial",
        status: "confirmed",
        lodging_payment_receipts: [
          {
            id: "mismatch",
            deleted_at: null,
            ai_review_status: "mismatch",
            ai_detected_amount: 45_000,
            ai_confidence: 0.95,
            ai_notes: "Monto distinto.",
          },
        ],
      },
      {
        amount: 10_000,
        type: "partial",
        status: "voided",
        lodging_payment_receipts: {
          id: "ignored",
          deleted_at: null,
          ai_review_status: "error",
          ai_detected_amount: null,
          ai_confidence: null,
          ai_notes: null,
        },
      },
    ];

    expect(summarizeReceiptReviews(payments)).toMatchObject({
      status: "mismatch",
      receiptCount: 2,
      issue: {
        paymentAmount: 50_000,
        detectedAmount: 45_000,
      },
    });
  });

  it("informa cuando no existe comprobante vigente", () => {
    expect(summarizeReceiptReviews([])).toEqual({
      status: "missing",
      receiptCount: 0,
      issue: null,
    });
  });
  it("no dice que coincide si otro cobro confirmado no tiene comprobante", () => {
    const receipt = {
      id: "a",
      deleted_at: null,
      ai_review_status: "matched" as const,
      ai_detected_amount: 50_000,
      ai_confidence: 0.95,
      ai_notes: null,
    };
    const payments: ReceiptPaymentRow[] = [
      { amount: 50_000, type: "deposit", status: "confirmed", payment_method: "transfer", lodging_payment_receipts: [receipt] },
      { amount: 70_000, type: "total", status: "confirmed", payment_method: "transfer", lodging_payment_receipts: [] },
      { amount: 30_000, type: "total", status: "voided", payment_method: "transfer", lodging_payment_receipts: [] },
      { amount: 20_000, type: "total", status: "confirmed", payment_method: "airbnb", lodging_payment_receipts: [] },
    ];
    expect(summarizeReceiptReviews(payments).status).toBe("missing");
    expect(summarizeReceiptReviews(payments.filter((p) => p.amount !== 70_000)).status).toBe("matched");
  });

  describe("comprobante compartido por varios pagos", () => {
    const receipt = (id: string, amount: number, sha: string | null) => ({
      id,
      deleted_at: null,
      ai_review_status: "mismatch" as const,
      ai_detected_amount: amount,
      ai_confidence: 0.95,
      ai_notes: null,
      file_sha256: sha,
    });
    const payment = (amount: number, rc: ReturnType<typeof receipt>): ReceiptPaymentRow => ({
      amount,
      type: "total",
      status: "confirmed",
      payment_method: "card",
      lodging_payment_receipts: [rc],
    });

    it("da por buenos los pagos que, juntos, suman lo que dice el comprobante", () => {
      const result = summarizeReceiptReviews([
        payment(30_000, receipt("a", 60_000, "x")),
        payment(30_000, receipt("b", 60_000, "x")),
      ]);
      expect(result.status).toBe("matched");
    });

    it("suma también los pagos de otras reservas que usan el mismo archivo", () => {
      const only = [payment(30_000, receipt("a", 60_000, "x"))];
      expect(summarizeReceiptReviews(only).status).toBe("mismatch");
      expect(summarizeReceiptReviews(only, { x: 60_000 }).status).toBe("matched");
    });

    it("marca no coincide cuando los pagos que lo usan no suman el comprobante", () => {
      const result = summarizeReceiptReviews([
        payment(29_750, receipt("a", 9_500, "x")),
        payment(29_750, receipt("b", 9_500, "x")),
      ]);
      expect(result.status).toBe("mismatch");
      expect(result.issue?.sharedTotal).toBe(59_500);
    });

    it("sin huella o con un solo pago valida como siempre", () => {
      expect(summarizeReceiptReviews([payment(30_000, receipt("a", 30_000, null))]).status).toBe("matched");
      expect(summarizeReceiptReviews([payment(30_000, receipt("a", 60_000, "x"))], { x: 30_000 }).status).toBe("mismatch");
    });
  });
});
