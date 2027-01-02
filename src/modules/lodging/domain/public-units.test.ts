import { describe, expect, it } from "vitest";
import {
  DEFAULT_PUBLIC_UNIT,
  findDefaultRoomId,
  parsePublicUnitSlug,
} from "./public-units";

describe("parsePublicUnitSlug", () => {
  it("acepta los hostales públicos y cae a Atacama con valores desconocidos", () => {
    expect(parsePublicUnitSlug("hostal-oasis-campestre")).toBe(
      "hostal-oasis-campestre",
    );
    expect(parsePublicUnitSlug("hostal-uruguay")).toBe("hostal-uruguay");
    expect(parsePublicUnitSlug("hostal-oasis-modulares")).toBe(
      "hostal-oasis-modulares",
    );
    expect(parsePublicUnitSlug("otro")).toBe(DEFAULT_PUBLIC_UNIT);
    expect(parsePublicUnitSlug(null)).toBe(DEFAULT_PUBLIC_UNIT);
    expect(parsePublicUnitSlug("constructor")).toBe(DEFAULT_PUBLIC_UNIT);
  });
});

describe("findDefaultRoomId", () => {
  const campestre = [
    { id: "a", code: "C1", name: "C1" },
    { id: "b", code: "HAB1", name: "HAB1" },
    { id: "c", code: "HAB2", name: "HAB2" },
  ];
  const modulares = [
    { id: "m2", code: "MOD2", name: "Modular 2" },
    { id: "m4", code: "MOD4", name: "Modular 4 (2C 1PL)" },
    { id: "p11", code: "PZ11", name: "Pieza 11 (1C 2PL)" },
  ];
  const atacama = [
    { id: "p3", code: "P3", name: "Pieza 3" },
    { id: "p4", code: "P4", name: "Pieza 4" },
  ];

  it("?hab distingue C1 de HAB1 (el número final solo no basta)", () => {
    expect(findDefaultRoomId(campestre, { hab: "c1" })).toBe("a");
    expect(findDefaultRoomId(campestre, { hab: "hab1" })).toBe("b");
    expect(findDefaultRoomId(campestre, { hab: "zzz" })).toBeUndefined();
  });

  it("?hab encuentra las habitaciones de Modulares por código", () => {
    expect(findDefaultRoomId(modulares, { hab: "mod2" })).toBe("m2");
    expect(findDefaultRoomId(modulares, { hab: "MOD4" })).toBe("m4");
    expect(findDefaultRoomId(modulares, { hab: "pz11" })).toBe("p11");
  });

  it("?pieza mantiene el comportamiento de Atacama", () => {
    expect(findDefaultRoomId(atacama, { pieza: "4" })).toBe("p4");
    expect(findDefaultRoomId(atacama, { pieza: " 3 " })).toBe("p3");
    expect(findDefaultRoomId(atacama, {})).toBeUndefined();
  });
});
