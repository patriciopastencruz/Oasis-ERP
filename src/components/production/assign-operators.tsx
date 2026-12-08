import { assignOperatorAction } from "@/modules/production/application/actions";
import type { Assignment, Operator } from "@/modules/production/application/queries";

/** Operadores asignados a un módulo, con formulario para asignar o quitar. */
export function AssignOperators({
  moduleId,
  assignments,
  operators,
  back,
  editable,
  compact = false,
}: {
  moduleId: string;
  assignments: Assignment[];
  operators: Operator[];
  back: string;
  editable: boolean;
  compact?: boolean;
}) {
  const assigned = new Set(assignments.map((a) => a.profile_id));
  const available = operators.filter((o) => !assigned.has(o.id));
  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"}>
      <ul className="flex flex-wrap gap-1.5">
        {assignments.length === 0 && <li className="text-xs text-[#8a97a6]">Sin operadores asignados</li>}
        {assignments.map((a) => (
          <li key={a.id} className="flex items-center gap-1 rounded-full bg-[#e8f0fa] px-2.5 py-0.5 text-xs font-semibold text-[#0b2f5f]">
            {a.operator_name ?? "Operador"}
            {editable && (
              <form action={assignOperatorAction}>
                <input type="hidden" name="module_id" value={moduleId} />
                <input type="hidden" name="profile_id" value={a.profile_id} />
                <input type="hidden" name="remove" value="1" />
                <input type="hidden" name="back" value={back} />
                <button aria-label={`Quitar a ${a.operator_name ?? "operador"}`} className="ml-0.5 text-[#5c6f85] hover:text-red-700">
                  ×
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
      {editable && available.length > 0 && (
        <form action={assignOperatorAction} className="flex gap-1.5">
          <input type="hidden" name="module_id" value={moduleId} />
          <input type="hidden" name="back" value={back} />
          <select name="profile_id" required defaultValue="" className="min-w-0 flex-1 rounded-lg border border-[#d5dce4] bg-white px-2 py-1.5 text-xs">
            <option value="" disabled>
              Asignar operador…
            </option>
            {available.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} · {o.role_name}
              </option>
            ))}
          </select>
          <button className="rounded-lg bg-[var(--oasis-primary,#0b4f9c)] px-3 py-1.5 text-xs font-semibold text-white">Asignar</button>
        </form>
      )}
      {editable && operators.length === 0 && (
        <p className="text-xs text-[#8a97a6]">No hay usuarios con el rol «Operador de producción» en Oasis Modulares.</p>
      )}
    </div>
  );
}
