import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { decideConnectorReplyAction } from "@/modules/lucia/connector/actions";
import { luciaContext } from "@/modules/lucia/application/queries";
import { Notice, formatDateTime } from "@/modules/lucia/ui";

export const dynamic = "force-dynamic";

type Chat = { contact_name: string | null; guest_name: string | null; contact_phone: string | null; last_inbound_at: string | null };

/** Respuestas que propuso Claude desde el conector: solo salen si se aprueban aquí. */
export default async function ApproveRepliesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const q = await searchParams;
  const { supabase } = await luciaContext("lucia.inbox.reply");
  const { data: replies } = await supabase
    .from("lucia_connector_replies")
    .select("id,conversation_id,content,created_at,chat:lucia_conversations(contact_name,guest_name,contact_phone,last_inbound_at)")
    .eq("status", "pending")
    .order("created_at");
  const rows = await Promise.all(
    (replies ?? []).map(async (r) => {
      const { data } = await supabase
        .from("lucia_messages")
        .select("id,direction,message_type,content")
        .eq("conversation_id", r.conversation_id)
        .order("created_at", { ascending: false })
        .limit(4);
      return { ...r, chat: (Array.isArray(r.chat) ? r.chat[0] : r.chat) as Chat | null, last: (data ?? []).reverse() };
    }),
  );

  return (
    <>
      <header className="flex items-center gap-3 bg-[#075e54] px-4 py-3 text-white">
        <Link href="/chats" aria-label="Volver a los chats"><ArrowLeft size={20} /></Link>
        <h1 className="font-semibold">Respuestas por aprobar</h1>
      </header>
      <main className="flex-1 space-y-4 p-4">
        <Notice success={q.success} error={q.error} />
        {rows.length === 0 && <p className="rounded-xl bg-white p-4 text-sm text-slate-600">No hay respuestas por aprobar.</p>}
        {rows.map((r) => (
          <section key={r.id} className="rounded-xl bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-baseline justify-between gap-2">
              <Link href={`/chats/${r.conversation_id}`} className="font-semibold underline">
                {r.chat?.guest_name || r.chat?.contact_name || r.chat?.contact_phone || "Cliente"}
              </Link>
              <span className="text-xs text-slate-500">{r.chat?.contact_phone} · {formatDateTime(r.created_at)}</span>
            </div>
            <ul className="mb-3 space-y-1 text-sm">
              {r.last.map((m) => (
                <li key={m.id} className={`whitespace-pre-wrap rounded-lg px-3 py-2 ${m.direction === "inbound" ? "mr-8 bg-slate-100" : "ml-8 bg-[#d9fdd3]"}`}>
                  {m.content || `(${m.message_type})`}
                </li>
              ))}
            </ul>
            {r.chat?.last_inbound_at && r.chat.last_inbound_at > r.created_at && (
              <p className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-800">El cliente escribió después de esta propuesta: revísala antes de enviar.</p>
            )}
            <form action={decideConnectorReplyAction}>
              <input type="hidden" name="reply_id" value={r.id} />
              <label className="block text-xs font-semibold text-slate-500" htmlFor={`t-${r.id}`}>Respuesta propuesta</label>
              <textarea id={`t-${r.id}`} name="content" defaultValue={r.content} rows={5} maxLength={4000} required className="mt-1 w-full rounded-lg border p-3 text-sm" />
              <div className="mt-3 flex gap-3">
                <button name="decision" value="send" className="flex-1 rounded-lg bg-[#075e54] px-4 py-3 font-semibold text-white">Aprobar y enviar</button>
                <button name="decision" value="discard" formNoValidate className="rounded-lg border px-4 py-3 font-semibold">Descartar</button>
              </div>
            </form>
          </section>
        ))}
      </main>
    </>
  );
}
