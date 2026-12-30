import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseConfig } from "@/lib/supabase/config";

/** Debe coincidir exactamente con la URL que se escribe en Claude. */
export const CONNECTOR_URL = "https://www.oasis-erp.cl/api/mcp/lucia";
const METADATA_URL = `${CONNECTOR_URL}/metadata`;

/** Metadatos (RFC 9728): Claude los lee para saber dónde iniciar sesión. */
export function connectorMetadata() {
  return Response.json(
    {
      resource: CONNECTOR_URL,
      resource_name: "WhatsApp de Lucía (OASIS ERP)",
      authorization_servers: [`${supabaseConfig().url.replace(/\/$/, "")}/auth/v1`],
      scopes_supported: ["email"],
      bearer_methods_supported: ["header"],
    },
    { headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } },
  );
}

export function unauthorized() {
  return Response.json(
    { error: "unauthorized" },
    { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${METADATA_URL}", scope="email"` } },
  );
}

/** Cliente con la sesión de la persona conectada: aplican sus permisos y RLS. */
export async function connectorClient(request: Request): Promise<SupabaseClient | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const { url, key } = supabaseConfig();
  const supabase = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { authorization: `Bearer ${token}` } },
  });
  const { data, error } = await supabase.auth.getUser(token);
  return error || !data.user ? null : supabase;
}
