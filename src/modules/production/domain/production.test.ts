import { describe, expect, it } from "vitest";
import { availableActions, stageStatus, summarizeModule, summarizeStages, type ProductionEvent, type StageInput } from "./production";

let seq = 0;
const ev = (stage_id: string, kind: ProductionEvent["kind"], local: string, extra: Partial<ProductionEvent> = {}): ProductionEvent => ({
  id: `e${++seq}`,
  seq,
  stage_id,
  kind,
  occurred_at: new Date(`${local}:00-03:00`).toISOString(),
  actor_id: "u1",
  actor_name: "Juan Soldador",
  reason: null,
  comment: null,
  voided_at: null,
  ...extra,
});
const stages: StageInput[] = [
  { id: "s1", position: 1, name: "Estructura", standard_days: 2, source: "route" },
  { id: "s2", position: 2, name: "Isopol", standard_days: 2, source: "route" },
];
const now = new Date("2026-12-16T12:00:00-03:00");

describe("etapas de producción", () => {
  it("deriva el estado de la última marca vigente, ignorando las anuladas y las uniones", () => {
    expect(stageStatus([])).toBe("pending");
    expect(stageStatus([ev("s1", "start", "2026-12-14T09:00"), ev("s1", "join", "2026-12-14T10:00")])).toBe("in_progress");
    expect(
      stageStatus([ev("s1", "start", "2026-12-14T09:00"), ev("s1", "finish", "2026-12-14T12:00", { voided_at: "2026-12-14T13:00:00Z" })]),
    ).toBe("in_progress");
  });

  it("descuenta la detención por falta de material y mide la espera del V°B° y entre etapas", () => {
    const events = [
      ev("s1", "start", "2026-12-14T09:00"),
      ev("s1", "stop", "2026-12-14T11:00", { reason: "material", comment: "Falta perfil" }),
      ev("s1", "resume", "2026-12-14T12:00"),
      ev("s1", "finish", "2026-12-15T12:00"),
      ev("s1", "approve", "2026-12-15T15:00", { actor_name: "Encargado" }),
      ev("s2", "start", "2026-12-15T16:00"),
    ];
    const [s1, s2] = summarizeStages(stages, events, new Set(), now);
    // 9–11 (2 h) + 12:00 lun → 12:00 mar (12→19 = 7 − 1,5 colación = 5,5; mar 9–12 = 3) = 10,5 h
    expect(s1.workedHours).toBe(10.5);
    expect(s1.stoppedHours).toBe(1);
    expect(s1.waitingApprovalHours).toBe(1.5); // 12:00 → 15:00 cruzó 13–14
    expect(s1.status).toBe("approved");
    expect(s1.standardHours).toBe(17);
    expect(s2.queueHours).toBe(1);
    expect(s2.status).toBe("in_progress");
    // En curso: martes 16–19 (3 h) + miércoles 9–12 (3 h)
    expect(s2.workedHours).toBe(6);

    const summary = summarizeModule([s1, s2], false, new Set(), now);
    expect(summary.status).toBe("in_progress");
    expect(summary.current?.id).toBe("s2");
    expect(summary.standardHours).toBe(34);
    expect(summary.progress).toBe(0.5);
    expect(summary.estimatedEnd).toEqual({ day: "2026-12-17", minute: 19 * 60 });
  });

  it("cuenta los retrabajos cuando el encargado observa", () => {
    const events = [
      ev("s1", "start", "2026-12-14T09:00"),
      ev("s1", "finish", "2026-12-14T12:00"),
      ev("s1", "observe", "2026-12-14T12:30", { comment: "Escuadra" }),
      ev("s1", "start", "2026-12-14T14:30"),
      ev("s1", "finish", "2026-12-14T16:30"),
    ];
    const [s1] = summarizeStages(stages, events, new Set(), now);
    expect(s1.reworks).toBe(1);
    expect(s1.workedHours).toBe(5);
    expect(s1.status).toBe("waiting_approval");
  });

  it("ofrece las acciones según el estado y los permisos", () => {
    expect(availableActions("pending", { work: true, approve: false }, false)).toEqual(["start"]);
    expect(availableActions("in_progress", { work: true, approve: false }, true)).toEqual(["finish", "stop"]);
    expect(availableActions("in_progress", { work: true, approve: false }, false)).toEqual(["finish", "join", "stop"]);
    expect(availableActions("waiting_approval", { work: true, approve: false }, true)).toEqual([]);
    expect(availableActions("waiting_approval", { work: false, approve: true }, false)).toEqual(["approve", "observe"]);
    expect(availableActions("observed", { work: true, approve: true }, true)).toEqual(["start"]);
  });
});

describe("sugerencia de tipo desde la cotización", () => {
  it("reconoce el revestimiento y el baño en el texto vendido", async () => {
    const { suggestRoute } = await import("./production");
    expect(suggestRoute("Módulo oficina 6x3 plancha acanalada con baño")).toEqual({ code: "A", bathroom: true });
    expect(suggestRoute("Modulo habitacional panel ISOPOL")).toEqual({ code: "B", bathroom: false });
    expect(suggestRoute("Módulo con siding, sin baño")).toEqual({ code: "C", bathroom: false });
    expect(suggestRoute("Bodega 3x2 con baño")).toEqual({ code: "D", bathroom: false });
    expect(suggestRoute("Radier 20 m2")).toEqual({ code: null, bathroom: false });
  });
});
