import { describe, expect, it } from "vitest";
import {
  canCloseMonth,
  defaultMonth,
  isMonth,
  marginPct,
  monthLabel,
  parseAmount,
  shiftMonth,
} from "./closing";

describe("cierre mensual de Oasis Modulares", () => {
  it("valida y mueve meses cruzando el año", () => {
    expect(isMonth("2026-11")).toBe(true);
    expect(isMonth("2026-13")).toBe(false);
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  });

  it("abre el mes anterior hasta que se cierre", () => {
    expect(defaultMonth("2026-12-03", null)).toBe("2026-11");
    expect(defaultMonth("2026-12-03", "2026-10")).toBe("2026-11");
    expect(defaultMonth("2026-12-03", "2026-11")).toBe("2026-12");
  });

  it("solo deja cerrar meses terminados", () => {
    expect(canCloseMonth("2026-11", "2026-11-30")).toBe(false);
    expect(canCloseMonth("2026-11", "2026-12-01")).toBe(true);
  });

  it("lee montos con puntos y signo peso", () => {
    expect(parseAmount("$ 1.250.000")).toBe(1250000);
    expect(parseAmount("0")).toBeNull();
    expect(parseAmount("12,5")).toBeNull();
  });

  it("calcula el margen sin dividir por cero", () => {
    expect(marginPct(250, 1000)).toBe(25);
    expect(marginPct(-100, 0)).toBeNull();
  });

  it("nombra el mes en español", () => {
    expect(monthLabel("2026-11")).toBe("Noviembre de 2026");
  });
});
