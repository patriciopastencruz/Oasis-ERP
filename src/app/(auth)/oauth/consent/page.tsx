import { redirect } from "next/navigation";
import { AuthCard } from "@/components/ui/auth-card";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { decideConnectorAccessAction } from "@/modules/lucia/connector/actions";

/** Supabase envía aquí a quien conecta una aplicación (Claude) con su cuenta del ERP. */
export default async function OAuthConsent({
  searchParams,
}: {
  searchParams: Promise<{ authorization_id?: string; error?: string }>;
}) {
  const { authorization_id: id, error: problem } = await searchParams;
  if (!id || !/^[\w-]+$/.test(id)) return <Problem text="El enlace de autorización no es válido. Vuelve a conectar desde Claude." />;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${id}`)}`);
  const { data: enabled } = await supabase.rpc("lucia_connector_enabled");
  if (!enabled) return <Problem text="Tu cuenta no tiene habilitado el conector de Lucía." />;
  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) return <Problem text="La solicitud venció o ya se usó. Vuelve a conectar desde Claude." />;
  if (!("authorization_id" in data)) redirect(data.redirect_url);

  return (
    <AuthCard title={`Conectar ${data.client.name}`} description={`Entrará con tu cuenta ${data.user.email}.`}>
      {problem && <p className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{problem}</p>}
      <ul className="list-disc space-y-2 pl-5 text-sm">
        <li>Podrá leer los chats de WhatsApp de Lucía.</li>
        <li>Podrá dejar respuestas propuestas. No puede enviarlas: tú apruebas cada una en el ERP.</li>
      </ul>
      <p className="mt-4 break-all text-xs text-slate-500">Al autorizar vuelves a: {data.redirect_uri}</p>
      <form action={decideConnectorAccessAction} className="mt-6 flex gap-3">
        <input type="hidden" name="authorization_id" value={id} />
        <button name="decision" value="approve" className="flex-1 rounded-xl bg-[#0b4f9c] px-4 py-3 font-semibold text-white">Autorizar</button>
        <button name="decision" value="deny" className="flex-1 rounded-xl border px-4 py-3 font-semibold">Rechazar</button>
      </form>
    </AuthCard>
  );
}

function Problem({ text }: { text: string }) {
  return <AuthCard title="No se pudo conectar" description={text}>{null}</AuthCard>;
}
