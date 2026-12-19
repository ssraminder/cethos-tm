"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addCommentAction, resolveCommentAction } from "./comment-actions";
import { hasTrackedMarks, parseTracked, splitClientNote } from "@/lib/ecoa/migration/tracked";

export interface RowMigration {
  action: "keep" | "review" | "edit";
  label: string;
  flags: string[];
  similarity: number | null;
  paper: string;
  tracked: string;
  reference: string;
  prefill: string;
  note: string;
}
export interface RowCommentView { id: string; body: string; author: string; mine: boolean; resolved: boolean; at: string }

/** What the paper version says, shown under the row. */
export function MigrationPanel({ m, current, targetLang, targetRtl }: { m: RowMigration; current: string; targetLang: string; targetRtl: boolean }) {
  const settled = m.action === "keep" && m.flags.length === 0;
  const tone = settled
    ? "bg-[color:var(--color-emerald-50)] text-[color:var(--color-emerald-700)]"
    : m.action === "edit" ? "bg-[color:var(--color-amber-100)] text-[color:var(--color-amber-800)]" : "bg-[color:var(--color-bg-blue)] text-[color:var(--color-teal-700)]";
  const target = `text-xs ${targetRtl ? "text-right" : ""}`;
  const fromFile = m.prefill.trim() && m.prefill.trim() !== current.trim() ? m.prefill : "";
  const showPaper = !!m.paper && (m.similarity ?? 0) < 100;
  const label = "text-[10px] text-[color:var(--color-slate-500)]";
  const notes = splitClientNote(m.note);
  const showTracked = hasTrackedMarks(m.tracked);
  return (
    <div className="font-sans whitespace-normal space-y-1.5" data-migration={m.action}>
      <div className="flex flex-wrap gap-1 text-[10px] font-semibold">
        <span className={`px-1.5 py-0.5 rounded ${tone}`}>{m.label}</span>
        {m.similarity !== null && <span className="px-1.5 py-0.5 rounded bg-[color:var(--color-slate-100)] text-[color:var(--color-slate-700)]">Paper match {Math.round(m.similarity)}%</span>}
        {m.flags.map((f) => <span key={f} className="px-1.5 py-0.5 rounded border border-[color:var(--color-slate-300)] text-[color:var(--color-slate-700)]">{f}</span>)}
      </div>
      {!settled && (
        <>
          {notes.note && <p className="text-xs text-[color:var(--color-slate-600)]">{notes.note}</p>}
          {notes.client && <p className="text-xs text-[color:var(--color-slate-700)]"><span className="font-semibold">Client's note: </span>{notes.client}</p>}
          {showTracked && (
            <div data-tracked>
              <div className={label}>What changed in the English <span className="ml-1 line-through text-red-700">removed</span> <span className="ml-1 underline text-green-700">added</span></div>
              <div className="text-xs">
                {parseTracked(m.tracked).map((o, i) => o.op === "del"
                  ? <del key={i} className="bg-red-100 text-red-800">{o.text}</del>
                  : o.op === "ins" ? <ins key={i} className="bg-green-100 text-green-800">{o.text}</ins> : <span key={i}>{o.text}</span>)}
              </div>
            </div>
          )}
          {(showPaper || m.reference || fromFile) && (
            <div className="grid gap-x-4 gap-y-1.5 grid-cols-[repeat(auto-fit,minmax(180px,1fr))]">
              {showPaper && <div><div className={label}>Paper English</div><div className="text-xs">{m.paper}</div></div>}
              {m.reference && <div><div className={label}>Validated translation</div><div dir={targetRtl ? "rtl" : "ltr"} lang={targetLang} className={target}>{m.reference}</div></div>}
              {fromFile && <div><div className={label}>Text in the file</div><div dir={targetRtl ? "rtl" : "ltr"} lang={targetLang} className={target}>{fromFile}</div></div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function RowComments({ segmentId, comments }: { segmentId: string; comments: RowCommentView[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const openCount = comments.filter((c) => !c.resolved).length;
  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: () => void) => start(async () => {
    setError(null);
    const res = await fn();
    if (!res.ok) { setError(res.error); return; }
    done?.();
    router.refresh();
  });
  return (
    <div className="font-sans text-xs">
      {comments.length > 0 && (
        <ul className="space-y-1 mb-1">
          {comments.map((c) => (
            <li key={c.id} className={`rounded border border-[color:var(--color-slate-200)] px-2 py-1 ${c.resolved ? "opacity-60" : "bg-[color:var(--color-amber-50)]"}`}>
              <div className="flex justify-between gap-2 text-[10px] text-[color:var(--color-slate-500)]">
                <span>{c.mine ? "You" : c.author}{c.resolved ? ", resolved" : ""}</span>
                <button type="button" disabled={pending} className="font-semibold hover:underline" onClick={() => act(() => resolveCommentAction(c.id, !c.resolved))}>{c.resolved ? "Reopen" : "Resolve"}</button>
              </div>
              <div className="whitespace-pre-wrap">{c.body}</div>
            </li>
          ))}
        </ul>
      )}
      {open ? (
        <div className="space-y-1">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={4000} autoFocus aria-label="Comment on this row"
            className="w-full rounded border border-[color:var(--color-slate-200)] px-2 py-1" placeholder="Question or note for the project manager" />
          <div className="flex gap-2">
            <button type="button" disabled={pending || !text.trim()} className="px-2 py-1 font-semibold rounded bg-[color:var(--color-navy)] text-white disabled:opacity-40"
              onClick={() => act(() => addCommentAction(segmentId, text), () => { setText(""); setOpen(false); })}>Add comment</button>
            <button type="button" className="px-2 py-1 font-semibold" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" className="text-[10px] font-semibold text-[color:var(--color-slate-600)] hover:underline" onClick={() => setOpen(true)}>
          {openCount > 0 ? "Add another comment" : "Comment"}
        </button>
      )}
      {error && <div className="text-[color:var(--color-rose-600)]">{error}</div>}
    </div>
  );
}
