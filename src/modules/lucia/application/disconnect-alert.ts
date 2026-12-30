import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { disconnectAlert, disconnectEmail } from "@/modules/lucia/domain/disconnect-alert";

/** Quién recibe la alerta (perfil del ERP; el correo se lee de su cuenta). */
const ALERT_PROFILES = ["1f5a8298-6a39-4fb7-990e-9174d108dd8d"];
const CONNECTION_URL = "https://www.oasis-erp.cl/lodging/lucia/conexion";

/** Revisa la conexión de cada empresa y avisa por correo si Lucía está caída. */
export async function alertIfDisconnected(admin: SupabaseClient, workerSince: string | null = null) {
  const { data: settings, error } = await admin
    .from("lucia_settings")
    .select("company_id,connection_status,worker_heartbeat_at");
  if (error) throw error;
  let sent = 0;
  for (const s of settings ?? []) {
    const lastEvent = async (type: string) => {
      const { data, error: eventError } = await admin
        .from("lucia_events")
        .select("created_at")
        .eq("company_id", s.company_id)
        .eq("event_type", type)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (eventError) throw eventError;
      return (data?.created_at as string | undefined) ?? null;
    };
    const [lastConnectedAt, lastLoggedOutAt, lastAlertAt] = await Promise.all(
      ["connected", "logged_out", "disconnect_alert"].map(lastEvent),
    );
    const alert = disconnectAlert(
      { status: s.connection_status, heartbeatAt: s.worker_heartbeat_at, lastConnectedAt, lastLoggedOutAt, lastAlertAt },
      Date.now(),
      workerSince,
    );
    if (!alert) continue;
    await sendAlert(admin, alert, `lucia-disconnect/${s.company_id}/${lastConnectedAt}/${lastAlertAt}`);
    const { error: logError } = await admin.rpc("lucia_record_event", {
      payload: {
        company_id: s.company_id,
        severity: "warning",
        event_type: "disconnect_alert",
        message: "Se avisó por correo que Lucía está desconectada.",
        context: alert,
      },
    });
    if (logError) throw logError;
    sent += 1;
  }
  return { sent };
}

async function sendAlert(admin: SupabaseClient, alert: NonNullable<ReturnType<typeof disconnectAlert>>, idempotencyKey: string) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!key || !from) throw new Error("Falta configurar RESEND_API_KEY y RESEND_FROM_EMAIL.");
  const { data: profiles, error } = await admin
    .from("profiles")
    .select("email")
    .in("id", ALERT_PROFILES)
    .eq("active", true)
    .is("deleted_at", null);
  if (error) throw error;
  const to = (profiles ?? []).map((p) => p.email as string | null).filter((email): email is string => Boolean(email));
  if (!to.length) throw new Error("La alerta de Lucía no tiene destinatarios.");
  const result = await new Resend(key).emails.send({ from, to, ...disconnectEmail(alert, CONNECTION_URL) }, { idempotencyKey });
  if (result.error) throw new Error(result.error.message);
}
