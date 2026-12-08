"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";

function SubmitYes() {
  const { pending } = useFormStatus();
  return (
    <button disabled={pending} className="w-full rounded-2xl bg-emerald-600 px-4 py-4 text-lg font-bold text-white disabled:opacity-60">
      {pending ? "Guardando…" : "Sí, terminé"}
    </button>
  );
}

/**
 * Botón «Terminar etapa» que pregunta antes de enviar, para evitar terminar por error.
 * Va dentro del <form> de la acción: solo el «Sí, terminé» envía el formulario.
 */
export function ConfirmFinish({ stageName, className }: { stageName: string; className: string }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className={className} onClick={() => setAsking(true)}>
        Terminar etapa
      </button>
    );
  }
  return (
    <div role="alertdialog" aria-labelledby="confirm-finish-title" className="rounded-2xl border-2 border-emerald-600 bg-emerald-50 p-4">
      <p id="confirm-finish-title" className="text-lg font-bold">
        ¿Seguro que terminaste esta etapa?
      </p>
      <p className="mt-1 text-sm text-[#2e3946]">
        «{stageName}» quedará esperando el V°B° del encargado y ya no podrás seguir marcando tiempo en ella.
      </p>
      <div className="mt-3 space-y-2">
        <SubmitYes />
        <button type="button" onClick={() => setAsking(false)} className="w-full rounded-2xl border-2 border-slate-300 bg-white px-4 py-3 font-bold text-slate-700">
          Cancelar, sigo trabajando
        </button>
      </div>
    </div>
  );
}
