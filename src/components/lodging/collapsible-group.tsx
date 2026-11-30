"use client";

import { useState, type ReactNode } from "react";

/** Fila de categoría del estado de resultados: abierta por defecto; el «−» la contrae y el «+» vuelve a mostrar el detalle (las filas hijas). */
export function CollapsibleGroup({ name, total, count, children }: { name: string; total: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <tr className="border-t">
        <td className="px-4 pt-2 text-xs font-bold text-slate-600">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={`${open ? "Contraer" : "Ver detalle de"} ${name}`}
            className="mr-2 inline-flex h-4 w-4 items-center justify-center rounded border border-slate-300 text-[11px] font-bold leading-none text-slate-600 hover:bg-slate-100"
          >
            {open ? "−" : "+"}
          </button>
          {name}
          <span className="ml-2 font-normal text-slate-400">{count} partidas</span>
        </td>
        <td className="pt-2 text-right text-xs font-bold tabular-nums text-slate-600">{total}</td>
        <td colSpan={3} />
      </tr>
      {open && children}
    </>
  );
}
