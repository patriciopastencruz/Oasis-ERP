// Hostales que aceptan solicitudes de reserva desde el sitio público.
// El slug es el segmento de la URL (/reservar/<slug>); code es el
// business_units.code al que se asocian las habitaciones y reservas.
export const PUBLIC_UNITS = {
  "hostal-uruguay": { code: "HU", label: "Hostal Oasis Atacama" },
  "hostal-oasis-campestre": { code: "HOB", label: "Hostal Oasis Campestre" },
  "hostal-oasis-modulares": { code: "HOC", label: "Hostal Oasis Modulares" },
} as const;

export type PublicUnitSlug = keyof typeof PUBLIC_UNITS;

export const DEFAULT_PUBLIC_UNIT: PublicUnitSlug = "hostal-uruguay";

export function parsePublicUnitSlug(value: unknown): PublicUnitSlug {
  return typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(PUBLIC_UNITS, value)
    ? (value as PublicUnitSlug)
    : DEFAULT_PUBLIC_UNIT;
}

/**
 * Preselección de habitación desde la URL del sitio del hostal:
 *  - ?hab=c1 / ?hab=hab3  → coincide con el código o nombre (sin espacios ni mayúsculas)
 *  - ?pieza=3             → "Pieza 3" (número final del nombre; sitio de Atacama)
 */
export function findDefaultRoomId(
  rooms: { id: string; code?: string | null; name: string }[],
  query: { hab?: string; pieza?: string },
) {
  const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();
  if (query.hab) {
    const wanted = norm(query.hab);
    return rooms.find(
      (r) => norm(r.name) === wanted || (r.code ? norm(r.code) === wanted : false),
    )?.id;
  }
  if (query.pieza) {
    const wanted = query.pieza.trim();
    return rooms.find((r) => r.name.match(/(\d+)\s*$/)?.[1] === wanted)?.id;
  }
  return undefined;
}
