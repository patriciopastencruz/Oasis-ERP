"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { salesContext } from "@/modules/sales/quotations/application/queries";
import { isMonth, parseAmount } from "@/modules/sales/closing/domain/closing";

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PATH = "/sales/closing";

function done(month: string | null, tab: string | null, type: "success" | "error", message: string): never {
  const params = new URLSearchParams();
  if (month) params.set("month", month);
  if (tab) params.set("tab", tab);
  params.set(type, message);
  redirect(`${PATH}?${params.toString()}`);
}
function errorMessage(error: { message?: string } | null) {
  const value = error?.message ?? "No fue posible completar la operación.";
  if (/autoriz|permission|row-level/i.test(value)) return "No tienes autorización para esta acción.";
  if (/check constraint/i.test(value)) return "Revisa los datos ingresados.";
  return value
    .replace("Ese mes ya esta cerrado", "Ese mes ya está cerrado: reábrelo para hacer cambios.")
    .replace("El mes todavia no termina", "El mes todavía no termina.")
    .replace("El mes ya esta cerrado", "El mes ya está cerrado.")
    .replace("Primero reabre los meses posteriores", "Primero reabre los meses posteriores.")
    .replace("Primero vuelve a cerrar los meses anteriores reabiertos", "Primero vuelve a cerrar los meses anteriores reabiertos.");
}
const monthOf = (form: FormData) => {
  const value = String(form.get("month") ?? "");
  return isMonth(value) ? value : null;
};

export async function createGeneralExpenseAction(form: FormData) {
  const { unit, supabase } = await salesContext("sales.closing.manage");
  const month = monthOf(form);
  const expenseDate = date.safeParse(form.get("expense_date"));
  const amount = parseAmount(form.get("net_amount"));
  if (!expenseDate.success) done(month, "gastos", "error", "Indica la fecha del gasto.");
  if (!amount) done(month, "gastos", "error", "Ingresa un monto válido.");
  const { error } = await supabase.rpc("om_create_general_expense", {
    target_unit: unit.id,
    payload: {
      expense_date: expenseDate.data,
      category: String(form.get("category") ?? ""),
      description: String(form.get("description") ?? ""),
      supplier_name: String(form.get("supplier_name") ?? ""),
      document_type: String(form.get("document_type") ?? ""),
      document_number: String(form.get("document_number") ?? ""),
      net_amount: amount,
      payment_method: String(form.get("payment_method") ?? ""),
    },
  });
  if (error) done(month, "gastos", "error", errorMessage(error));
  revalidatePath(PATH);
  done(expenseDate.data.slice(0, 7), "gastos", "success", "Gasto general registrado.");
}

export async function voidGeneralExpenseAction(form: FormData) {
  const { supabase } = await salesContext("sales.closing.manage");
  const month = monthOf(form);
  const id = uuid.safeParse(form.get("expense_id"));
  if (!id.success) done(month, "gastos", "error", "Gasto no válido.");
  const { error } = await supabase.rpc("om_void_general_expense", {
    target_expense: id.data,
    reason: String(form.get("reason") ?? ""),
  });
  if (error) done(month, "gastos", "error", errorMessage(error));
  revalidatePath(PATH);
  done(month, "gastos", "success", "Gasto anulado.");
}

export async function createCollectionAction(form: FormData) {
  const { supabase } = await salesContext("sales.closing.manage");
  const month = monthOf(form);
  const project = uuid.safeParse(form.get("project_id"));
  const collectionDate = date.safeParse(form.get("collection_date"));
  const amount = parseAmount(form.get("amount"));
  if (!project.success) done(month, "cobros", "error", "Elige el proyecto.");
  if (!collectionDate.success) done(month, "cobros", "error", "Indica la fecha del cobro.");
  if (!amount) done(month, "cobros", "error", "Ingresa un monto válido.");
  const { error } = await supabase.rpc("om_create_project_collection", {
    payload: {
      project_id: project.data,
      collection_date: collectionDate.data,
      kind: String(form.get("kind") ?? ""),
      amount,
      payment_method: String(form.get("payment_method") ?? ""),
      document_number: String(form.get("document_number") ?? ""),
      notes: String(form.get("notes") ?? ""),
    },
  });
  if (error) done(month, "cobros", "error", errorMessage(error));
  revalidatePath(PATH);
  done(collectionDate.data.slice(0, 7), "cobros", "success", "Cobro registrado.");
}

export async function voidCollectionAction(form: FormData) {
  const { supabase } = await salesContext("sales.closing.manage");
  const month = monthOf(form);
  const id = uuid.safeParse(form.get("collection_id"));
  if (!id.success) done(month, "cobros", "error", "Cobro no válido.");
  const { error } = await supabase.rpc("om_void_project_collection", {
    target_collection: id.data,
    reason: String(form.get("reason") ?? ""),
  });
  if (error) done(month, "cobros", "error", errorMessage(error));
  revalidatePath(PATH);
  done(month, "cobros", "success", "Cobro anulado.");
}

export async function closeMonthAction(form: FormData) {
  const { unit, supabase } = await salesContext("sales.closing.close");
  const month = monthOf(form);
  if (!month) done(null, null, "error", "Mes no válido.");
  const { error } = await supabase.rpc("om_monthly_close", {
    target_unit: unit.id,
    target_month: `${month}-01`,
    notes_text: String(form.get("notes") ?? ""),
  });
  if (error) done(month, null, "error", errorMessage(error));
  revalidatePath(PATH);
  done(month, null, "success", "Mes cerrado. El resultado quedó guardado.");
}

export async function reopenMonthAction(form: FormData) {
  const { unit, supabase } = await salesContext("sales.closing.close");
  const month = monthOf(form);
  if (!month) done(null, null, "error", "Mes no válido.");
  const { error } = await supabase.rpc("om_monthly_reopen", {
    target_unit: unit.id,
    target_month: `${month}-01`,
    reason: String(form.get("reason") ?? ""),
  });
  if (error) done(month, null, "error", errorMessage(error));
  revalidatePath(PATH);
  done(month, null, "success", "Mes reabierto.");
}
