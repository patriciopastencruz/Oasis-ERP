/**
 * Alerta por correo cuando Lucía queda fuera de WhatsApp. No puede avisar por
 * WhatsApp (es justo lo que se cayó) y antes nadie se enteraba: estuvo días
 * sin contestar. Todo se deriva de lo ya registrado; no hay banderas.
 */
export type DisconnectReason = "logged_out" | "worker_down" | "no_connection";
export type DisconnectState = {
  status: string | null;
  heartbeatAt: string | null;
  lastConnectedAt: string | null;
  lastLoggedOutAt: string | null;
  lastAlertAt: string | null;
};

const MINUTE = 60_000;
/** Cortes más breves son reconexiones normales. */
export const ALERT_AFTER_MS = 5 * MINUTE;
const HEARTBEAT_STALE_MS = 15 * MINUTE;
/** Si sigue desconectada, se recuerda una vez al día. */
const REMIND_EVERY_MS = 23 * 60 * MINUTE;

const time = (value: string | null) => (value ? new Date(value).getTime() : 0);

/** `workerSince`: desde cuándo dice el worker que no logra conectarse. */
export function disconnectAlert(
  state: DisconnectState,
  now: number,
  workerSince: string | null = null,
): { reason: DisconnectReason; since: string } | null {
  const outage = currentOutage(state, now, workerSince);
  if (!outage || now - time(outage.since) < ALERT_AFTER_MS) return null;
  const alerted = time(state.lastAlertAt);
  if (alerted > time(state.lastConnectedAt) && now - alerted < REMIND_EVERY_MS) return null;
  return outage;
}

function currentOutage(state: DisconnectState, now: number, workerSince: string | null) {
  if (state.heartbeatAt && now - time(state.heartbeatAt) > HEARTBEAT_STALE_MS)
    return { reason: "worker_down" as const, since: state.heartbeatAt };
  if (state.status === "connected") return null;
  if (state.lastLoggedOutAt && time(state.lastLoggedOutAt) > time(state.lastConnectedAt))
    return { reason: "logged_out" as const, since: state.lastLoggedOutAt };
  return workerSince ? { reason: "no_connection" as const, since: workerSince } : null;
}

const STEPS: Record<DisconnectReason, { what: string; todo: string }> = {
  logged_out: {
    what: "WhatsApp cerró la sesión de Lucía y hay que escanear un QR nuevo.",
    todo: "En el teléfono de Lucía: WhatsApp → Dispositivos vinculados → Vincular un dispositivo, y escanea el QR de la página Conexión del ERP.",
  },
  worker_down: {
    what: "El servicio que conecta a Lucía con WhatsApp dejó de funcionar.",
    todo: "Revisa en Render que el servicio esté activo y que no haya una factura pendiente.",
  },
  no_connection: {
    what: "Lucía no logra conectarse a WhatsApp.",
    todo: "Revisa la página Conexión del ERP. Si muestra un QR, escanéalo desde el teléfono de Lucía.",
  },
};

export function disconnectEmail(alert: { reason: DisconnectReason; since: string }, connectionUrl: string) {
  const since = new Intl.DateTimeFormat("es-CL", {
    timeZone: "America/Santiago",
    dateStyle: "long",
    timeStyle: "short",
  }).format(new Date(alert.since));
  const { what, todo } = STEPS[alert.reason];
  return {
    subject: "[OASIS ERP] Lucía está desconectada de WhatsApp",
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937;font-size:14px;line-height:1.5">
<p><b>Lucía está desconectada de WhatsApp desde el ${since}.</b></p>
<p>${what}</p>
<p>Mientras tanto no recibe ni contesta a los clientes, y no salen los avisos al grupo del equipo. Recepción debe contestar desde el teléfono de Lucía.</p>
<p><b>Qué hacer:</b> ${todo}</p>
<p><a href="${connectionUrl}">Abrir la página Conexión</a></p>
<p style="font-size:12px;color:#64748b">Enviado automáticamente por OASIS ERP. Se repite una vez al día mientras siga desconectada.</p>
</body></html>`,
  };
}
