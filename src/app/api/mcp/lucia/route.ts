import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { connectorClient, unauthorized } from "@/modules/lucia/connector/auth";
import { createLuciaMcpServer } from "@/modules/lucia/connector/server";

export const runtime = "nodejs";
export const maxDuration = 30;

// Conector de Claude (MCP remoto, sin estado). Entra con la cuenta del ERP de
// la persona por OAuth de Supabase; ver docs/conector-claude-lucia.md.
export async function POST(request: Request) {
  const supabase = await connectorClient(request);
  if (!supabase) return unauthorized();
  const { data: enabled, error } = await supabase.rpc("lucia_connector_enabled");
  if (error) return Response.json({ error: "unavailable" }, { status: 503 });
  if (!enabled) return Response.json({ error: "forbidden" }, { status: 403 });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await createLuciaMcpServer(supabase).connect(transport);
  return transport.handleRequest(request);
}

// Sin sesiones ni canal de eventos: solo POST. Sin credencial responde 401
// para que Claude encuentre el inicio de sesión.
export async function GET(request: Request) {
  if (!request.headers.get("authorization")) return unauthorized();
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
