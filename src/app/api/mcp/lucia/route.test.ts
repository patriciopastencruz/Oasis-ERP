import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/lucia/connector/auth", () => ({
  connectorClient: async () => state.client,
  unauthorized: () => new Response(null, { status: 401 }),
}));
import { POST } from "./route";

const call = (body: unknown) =>
  POST(new Request("https://erp.test/api/mcp/lucia", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify(body),
  }));
const enabled = (value: boolean) => ({ rpc: async () => ({ data: value, error: null }) });

describe("POST /api/mcp/lucia", () => {
  beforeEach(() => { state.client = enabled(true); });

  it("pide iniciar sesión sin credencial y rechaza cuentas no habilitadas", async () => {
    state.client = null;
    expect((await call({})).status).toBe(401);
    state.client = enabled(false);
    expect((await call({})).status).toBe(403);
  });

  it("responde initialize y tools/list en peticiones independientes, sin sesión", async () => {
    const init = await call({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude", version: "1" } },
    });
    expect(init.status).toBe(200);
    expect((await init.json()).result.serverInfo.name).toBe("oasis-lucia");
    expect((await call({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((await list.json()).result.tools).toHaveLength(4);
  });
});
