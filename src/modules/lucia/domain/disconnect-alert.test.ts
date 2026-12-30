import { describe, expect, it } from "vitest";
import { disconnectAlert, disconnectEmail, type DisconnectState } from "./disconnect-alert";

const now = new Date("2026-12-21T18:00:00Z").getTime();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const base: DisconnectState = {
  status: "connected",
  heartbeatAt: ago(1),
  lastConnectedAt: ago(600),
  lastLoggedOutAt: null,
  lastAlertAt: null,
};

describe("alerta de desconexión de Lucía", () => {
  it("no avisa si está conectada ni por un corte breve", () => {
    expect(disconnectAlert(base, now)).toBeNull();
    expect(disconnectAlert({ ...base, status: "error" }, now, ago(2))).toBeNull();
    expect(disconnectAlert({ ...base, status: "qr_pending", lastLoggedOutAt: ago(3) }, now)).toBeNull();
  });

  it("avisa cuando se cerró la sesión, con la hora en que ocurrió", () => {
    const state = { ...base, status: "qr_pending", lastLoggedOutAt: ago(6) };
    expect(disconnectAlert(state, now, ago(1))).toEqual({ reason: "logged_out", since: ago(6) });
  });

  it("un cierre de sesión anterior a la última conexión no cuenta", () => {
    const state = { ...base, status: "error", lastLoggedOutAt: ago(900) };
    expect(disconnectAlert(state, now)).toBeNull();
    expect(disconnectAlert(state, now, ago(10))?.reason).toBe("no_connection");
  });

  it("avisa si el worker dejó de dar señales, aunque el último estado sea conectada", () => {
    expect(disconnectAlert({ ...base, heartbeatAt: ago(120) }, now)).toEqual({ reason: "worker_down", since: ago(120) });
  });

  it("avisa una vez por caída, la recuerda al día siguiente y vuelve a avisar en una caída nueva", () => {
    const down = { ...base, status: "qr_pending", lastLoggedOutAt: ago(300) };
    expect(disconnectAlert({ ...down, lastAlertAt: ago(290) }, now)).toBeNull();
    const longDown = { ...base, status: "qr_pending", lastConnectedAt: ago(3000), lastLoggedOutAt: ago(2000) };
    expect(disconnectAlert({ ...longDown, lastAlertAt: ago(24 * 60) }, now)).not.toBeNull();
    expect(disconnectAlert({ ...down, lastAlertAt: ago(700) }, now)).not.toBeNull();
  });

  it("el correo dice desde cuándo, en hora de Chile, y qué hacer", () => {
    const { html } = disconnectEmail({ reason: "logged_out", since: "2026-12-21T17:40:00Z" }, "https://erp.test/conexion");
    expect(html).toContain("21 de diciembre de 2026");
    expect(html).toMatch(/2:40|14:40/);
    expect(html).toContain("Dispositivos vinculados");
    expect(html).toContain("https://erp.test/conexion");
  });
});
