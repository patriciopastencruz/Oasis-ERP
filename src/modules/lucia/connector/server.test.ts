import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { createLuciaMcpServer, replyState, searchTerm } from "./server";

const CHAT = "00000000-0000-4000-8000-000000000001";

/** Imita el constructor de consultas: cada filtro se anota y al final entrega `data`. */
function fakeSupabase(data: unknown[]) {
  const calls: [string, ...unknown[]][] = [];
  const query: unknown = new Proxy({}, {
    get: (_, name: string) =>
      name === "then"
        ? (resolve: (value: unknown) => void) => resolve({ data, error: null })
        : (...args: unknown[]) => { calls.push([name, ...args]); return query; },
  });
  const rpc = vi.fn(async () => ({ data: "propuesta-1", error: null as { message: string } | null }));
  return { client: { from: (table: string) => { calls.push(["from", table]); return query; }, rpc } as unknown as SupabaseClient, calls, rpc };
}

async function connect(supabase: SupabaseClient) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "prueba", version: "1" });
  await Promise.all([createLuciaMcpServer(supabase).connect(a), client.connect(b)]);
  return client;
}
const textOf = (result: unknown) => (result as { content: { text: string }[] }).content[0].text;

describe("conector de Claude para Lucía", () => {
  it("no ofrece ninguna herramienta que envíe mensajes", async () => {
    const client = await connect(fakeSupabase([]).client);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["leer_chat", "listar_chats", "proponer_respuesta", "ver_respuestas"]);
  });

  it("proponer solo guarda la propuesta y entrega el enlace para aprobar", async () => {
    const { client: supabase, rpc } = fakeSupabase([]);
    const client = await connect(supabase);
    const result = await client.callTool({ name: "proponer_respuesta", arguments: { chat_id: CHAT, texto: " Hola " } });
    expect(rpc.mock.calls).toEqual([["lucia_connector_propose", { target_conversation: CHAT, body: "Hola" }]]);
    expect(textOf(result)).toContain("no enviada");
    expect(textOf(result)).toContain("/chats/aprobar");
  });

  it("si la base rechaza la propuesta, lo informa como error", async () => {
    const { client: supabase, rpc } = fakeSupabase([]);
    rpc.mockResolvedValueOnce({ data: null as unknown as string, error: { message: "La conversación está cerrada" } });
    const result = await (await connect(supabase)).callTool({ name: "proponer_respuesta", arguments: { chat_id: CHAT, texto: "Hola" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("cerrada");
  });

  it("lee el chat en orden y deja fuera el simulador al listar", async () => {
    const rows = [
      { sender_type: "lucia", message_type: "text", content: "segundo", delivery_status: "sent", created_at: "2026-12-30T13:01:00Z" },
      { sender_type: "customer", message_type: "text", content: "primero", delivery_status: "received", created_at: "2026-12-30T13:00:00Z" },
    ];
    const chat = JSON.parse(textOf(await (await connect(fakeSupabase(rows).client)).callTool({ name: "leer_chat", arguments: { chat_id: CHAT, limite: 2 } })));
    expect(chat.mensajes.map((m: { texto: string }) => m.texto)).toEqual(["primero", "segundo"]);
    expect(chat.siguiente_antes_de).toBe("2026-12-30T13:00:00Z");
    const list = fakeSupabase([]);
    await (await connect(list.client)).callTool({ name: "listar_chats", arguments: {} });
    expect(list.calls).toContainEqual(["eq", "channel", "whatsapp"]);
  });

  it("la búsqueda no puede alterar el filtro", () => {
    expect(searchTerm("Ana,status.eq.closed)%")).toBe("Ana status eq closed");
    expect(searchTerm(" +56 9  1234 ")).toBe("+56 9 1234");
  });

  it("solo dice enviada cuando salió por WhatsApp", () => {
    expect(replyState("sent", "queued")).toContain("en cola");
    expect(replyState("sent", "sent")).toBe("enviada");
    expect(replyState("sent", "failed")).toContain("falló");
    expect(replyState("pending")).toContain("pendiente");
  });

  it("la base impide enviar con la sesión de una aplicación conectada", () => {
    const sql = readFileSync("supabase/migrations/20261230131159_lucia_claude_connector.sql", "utf8");
    expect(sql).toMatch(/^begin;[\s\S]*commit;\s*$/);
    expect(sql).toContain("pg_get_functiondef('public.lucia_conversation_for_reply(uuid)'::regprocedure)");
    expect(sql).toContain("if public.lucia_is_oauth_session() then raise exception 'El envío se aprueba dentro del ERP'");
    expect(sql).toContain("alter table public.lucia_connector_replies enable row level security");
  });
});
