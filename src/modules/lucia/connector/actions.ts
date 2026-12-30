"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requirePermission } from "@/modules/platform/auth/application/session";

const APPROVE_PATH = "/chats/aprobar";

export async function decideConnectorAccessAction(form: FormData) {
  await requirePermission("lucia.inbox.reply");
  const id = z.string().regex(/^[\w-]+$/).parse(form.get("authorization_id"));
  const supabase = await createSupabaseServerClient();
  const approve = form.get("decision") === "approve";
  if (approve) {
    const { data: enabled } = await supabase.rpc("lucia_connector_enabled");
    if (!enabled) redirect("/no-access");
  }
  const { data, error } = approve
    ? await supabase.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
    : await supabase.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
  if (error || !data)
    redirect(`/oauth/consent?authorization_id=${id}&error=${encodeURIComponent("No se pudo completar. Vuelve a conectar desde Claude.")}`);
  redirect(data.redirect_url);
}

export async function decideConnectorReplyAction(form: FormData) {
  await requirePermission("lucia.inbox.reply");
  const id = z.string().uuid().parse(form.get("reply_id"));
  const send = form.get("decision") === "send";
  const supabase = await createSupabaseServerClient();
  const { error } = send
    ? await supabase.rpc("lucia_connector_send", { target_reply: id, final_content: String(form.get("content") ?? "") })
    : await supabase.rpc("lucia_connector_discard", { target_reply: id });
  revalidatePath(APPROVE_PATH);
  redirect(
    `${APPROVE_PATH}?${error ? "error" : "success"}=${encodeURIComponent(
      error ? error.message : send ? "Aprobada. Sale por WhatsApp en unos segundos." : "Respuesta descartada.",
    )}`,
  );
}
