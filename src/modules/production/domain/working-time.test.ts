import { describe, expect, it } from "vitest";
import { addEffectiveHours, effectiveHours, formatHours, HOURS_PER_WORKDAY } from "./working-time";

// Diciembre 2026 en Santiago es UTC-3 (horario de verano).
const at = (local: string) => new Date(`${local}:00-03:00`);

describe("horas efectivas de la jornada", () => {
  it("un día hábil completo son 8,5 h", () => {
    expect(HOURS_PER_WORKDAY).toBe(8.5);
    expect(effectiveHours(at("2026-12-09T09:00"), at("2026-12-09T19:00"))).toBe(8.5);
  });

  it("el ejemplo del dueño: inicia el lunes 9:00 y termina el martes 12:00 = 11,5 h", () => {
    expect(effectiveHours(at("2026-12-14T09:00"), at("2026-12-15T12:00"))).toBe(11.5);
  });

  it("descuenta la colación solo si el trabajo cruzó completo el tramo 13:00–14:00", () => {
    expect(effectiveHours(at("2026-12-09T09:00"), at("2026-12-09T12:00"))).toBe(3);
    expect(effectiveHours(at("2026-12-09T09:00"), at("2026-12-09T16:00"))).toBe(5.5);
    expect(effectiveHours(at("2026-12-09T14:30"), at("2026-12-09T19:00"))).toBe(4.5);
    expect(effectiveHours(at("2026-12-09T09:00"), at("2026-12-09T13:30"))).toBe(4.5);
  });

  it("no cuenta noches, fines de semana, feriados ni horas fuera de la jornada", () => {
    // Viernes 11 a lunes 14: 8,5 + 8,5
    expect(effectiveHours(at("2026-12-11T09:00"), at("2026-12-14T19:00"))).toBe(17);
    expect(effectiveHours(at("2026-12-09T07:00"), at("2026-12-09T21:30"))).toBe(8.5);
    expect(effectiveHours(at("2026-12-12T09:00"), at("2026-12-13T19:00"))).toBe(0);
    // Martes 8 de diciembre es feriado.
    expect(effectiveHours(at("2026-12-07T09:00"), at("2026-12-09T19:00"), new Set(["2026-12-08"]))).toBe(17);
  });

  it("estima el término avanzando horas efectivas con la colación habitual", () => {
    // Tipo B sin baño: 6 días = 51 h desde el lunes 14 a las 9:00 → lunes 21 a las 19:00.
    expect(addEffectiveHours(at("2026-12-14T09:00"), 51)).toEqual({ day: "2026-12-21", minute: 19 * 60 });
    expect(addEffectiveHours(at("2026-12-14T09:00"), 4)).toEqual({ day: "2026-12-14", minute: 13 * 60 });
    expect(addEffectiveHours(at("2026-12-14T09:00"), 5)).toEqual({ day: "2026-12-14", minute: 15 * 60 + 30 });
    // Navidad no cuenta: el viernes 25 se salta.
    expect(addEffectiveHours(at("2026-12-24T09:00"), 17, new Set(["2026-12-25"]))).toEqual({ day: "2026-12-28", minute: 19 * 60 });
  });

  it("formatea horas legibles", () => {
    expect(formatHours(11.5)).toBe("11 h 30 min");
    expect(formatHours(8)).toBe("8 h");
    expect(formatHours(0.25)).toBe("15 min");
  });
});
