/**
 * Cierre mensual de gestión de Oasis Modulares. La venta y el costo de un proyecto
 * entran al mes en que se entrega; lo gastado en proyectos abiertos es obra en curso.
 * Los montos los calcula la base (`om_monthly_summary`); aquí solo hay etiquetas y fechas.
 */

export const generalExpenseCategories = {
  sueldos: "Sueldos",
  arriendo: "Arriendo",
  servicios_basicos: "Servicios básicos",
  vehiculos: "Vehículos",
  combustible: "Combustible",
  herramientas: "Herramientas",
  marketing: "Marketing",
  administracion: "Administración y contabilidad",
  impuestos_patentes: "Impuestos y patentes",
  otros: "Otros",
} as const;
export type GeneralExpenseCategory = keyof typeof generalExpenseCategories;

export const generalExpenseDocuments = {
  factura: "Factura",
  boleta: "Boleta",
  boleta_honorarios: "Boleta de honorarios",
  factura_exenta: "Factura exenta",
  liquidacion_sueldo: "Liquidación de sueldo",
  sin_documento: "Sin documento",
  otro: "Otro",
} as const;

export const collectionKinds = {
  anticipo: "Anticipo",
  estado_pago: "Estado de pago",
  saldo: "Saldo",
} as const;

export const collectionMethods = {
  transferencia: "Transferencia",
  efectivo: "Efectivo",
  cheque: "Cheque",
  tarjeta: "Tarjeta",
  otro: "Otro",
} as const;

/** Solo la factura trae IVA recuperable (la base calcula el 19%); en lo demás el monto es el costo. */
export const documentHasIva = (documentType: string) => documentType === "factura";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonth(value: string | null | undefined): value is string {
  return MONTH.test(value ?? "");
}

export function shiftMonth(month: string, delta: number) {
  const d = new Date(`${month}-01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return d.toISOString().slice(0, 7);
}

/** Mes que conviene abrir por defecto: el anterior mientras no se cierre, después el actual. */
export function defaultMonth(today: string, lastClosed: string | null) {
  const current = today.slice(0, 7);
  const previous = shiftMonth(current, -1);
  return lastClosed && lastClosed >= previous ? current : previous;
}

/** Un mes se puede cerrar solo cuando ya terminó. */
export function canCloseMonth(month: string, today: string) {
  return month < today.slice(0, 7);
}

export function monthLabel(month: string) {
  const label = new Intl.DateTimeFormat("es-CL", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(new Date(`${month}-15T12:00:00Z`));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Monto en pesos: acepta "45000", "45.000" o "$ 45.000"; devuelve un entero mayor que 0 o null. */
export function parseAmount(value: FormDataEntryValue | null) {
  const text = String(value ?? "").replace(/[$\s]/g, "").replace(/\./g, "");
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n > 0 && n <= 10_000_000_000 ? n : null;
}

type Row = Record<string, unknown>;
export type MonthlySummary = {
  month: string;
  generated_at: string;
  delivered: Row[];
  cancelled: Row[];
  wip: Row[];
  general_by_category: { category: string; amount: number; lines: number }[];
  general_expenses: Row[];
  collections: Row[];
  totals: {
    sales: number;
    project_costs: number;
    gross_margin: number;
    general_expenses: number;
    result: number;
    wip: number;
    collections: number;
    payments: number;
    net_cash: number;
    receivable: number;
  };
};

/** Margen sobre la venta; sin venta no hay porcentaje. */
export function marginPct(result: number, sales: number) {
  return sales > 0 ? Math.round((result / sales) * 1000) / 10 : null;
}
