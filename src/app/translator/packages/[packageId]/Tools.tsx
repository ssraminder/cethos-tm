"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { confirmMatchingAction, deliverAllAction, importWorkbookAction, runQaCheckAction } from "./actions";

const BTN = "px-3 py-2 text-sm font-semibold rounded-md disabled:opacity-50 disabled:cursor-not-allowed";
const SECONDARY = `${BTN} border border-[color:var(--color-slate-200)] bg-white hover:bg-[color:var(--color-slate-50)]`;

export function Tools({ packageId, matching, canDeliver, ready, qaOpen, qaMustFix }: { packageId: string; matching: number; canDeliver: boolean; ready: number; qaOpen: number; qaMustFix: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [what, setWhat] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string; list?: string[] } | null>(null);
  const form = useRef<HTMLFormElement>(null);

  const run = (label: string, fn: () => Promise<{ ok: boolean; text: string; list?: string[] }>) => start(async () => {
    setWhat(label);
    setMessage(null);
    setMessage(await fn());
    router.refresh();
  });
  const n = (x: number, word: string) => `${x} ${word}${x === 1 ? "" : "s"}`;

  return (
    <section className="bg-white rounded-xl border border-[color:var(--color-border)] p-5 mb-6 space-y-3" aria-label="Package tools">
      <div className="flex flex-wrap items-center gap-3">
        {matching > 0 && (
          <button type="button" disabled={pending} className={`${BTN} bg-[color:var(--color-emerald-600)] text-white`} onClick={() => run("confirm", async () => {
            const r = await confirmMatchingAction(packageId);
            return r.ok ? { ok: true, text: `${n(r.confirmed, "row")} confirmed.` } : { ok: false, text: r.error };
          })}>{pending && what === "confirm" ? "Confirming…" : `Confirm ${n(matching, "matching row")}`}</button>
        )}
        <button type="button" disabled={pending} className={SECONDARY} onClick={() => run("qa", async () => {
          const r = await runQaCheckAction(packageId);
          if (!r.ok) return { ok: false, text: r.error };
          const found = r.open === 0 ? "No errors found." : `${n(r.open, "error")} found, ${r.mustFix} of them must be fixed. Download the Excel file to see them on the sheet "QA errors".`;
          return { ok: r.skipped.length === 0 && r.mustFix === 0, text: `${n(r.files, "file")} checked. ${found}${r.skipped.length ? " Not checked:" : ""}`, list: r.skipped };
        })}>{pending && what === "qa" ? "Checking…" : "Run QA check"}</button>
        <a href={`/api/migrations/${packageId}/workbook`} className={SECONDARY}>{qaOpen > 0 ? "Download Excel with QA errors" : "Download Excel"}</a>
        {canDeliver && (
          <button type="button" disabled={pending || ready === 0} className={`${BTN} bg-[color:var(--color-navy)] text-white`} onClick={() => run("deliver", async () => {
            const r = await deliverAllAction(packageId);
            return r.ok ? { ok: r.problems.length === 0, text: `${n(r.delivered, "file")} delivered.`, list: r.problems } : { ok: false, text: r.error };
          })}>{pending && what === "deliver" ? "Delivering…" : `Deliver ${n(ready, "finished file")}`}</button>
        )}
      </div>
      <form ref={form} className="flex flex-wrap items-center gap-3" onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        run("import", async () => {
          const r = await importWorkbookAction(packageId, fd);
          if (!r.ok) return { ok: false, text: r.error };
          form.current?.reset();
          return {
            ok: r.problems.length === 0,
            text: `${n(r.saved, "row")} saved, ${r.confirmed} of them confirmed. ${n(r.comments, "comment")} added.${r.qa ? ` QA errors: ${r.qa.fixed} fixed, ${r.qa.answered} answered "Not an error", ${r.qa.open} still open (${r.qa.mustFix} must be fixed).` : ""}${r.problems.length ? ` ${n(r.problems.length, "row")} could not be used:` : ""}`,
            list: r.problems,
          };
        });
      }}>
        <label htmlFor="workbook" className="text-sm">Upload reviewed Excel</label>
        <input id="workbook" name="file" type="file" accept=".xlsx" required className="text-sm" />
        <button className={SECONDARY} disabled={pending}>{pending && what === "import" ? "Reading…" : "Upload"}</button>
      </form>
      {qaOpen > 0 && (
        <p className={`text-sm ${qaMustFix > 0 ? "text-[color:var(--color-rose-600)]" : "text-[color:var(--color-slate-500)]"}`}>
          QA check: {n(qaOpen, "error")} open, {qaMustFix} must be fixed. They are on the sheet &quot;QA errors&quot; of the Excel file.
        </p>
      )}
      {message && (
        <div role="status" className={`text-sm ${message.ok ? "text-[color:var(--color-emerald-700)]" : "text-[color:var(--color-rose-600)]"}`}>
          {message.text}
          {message.list && message.list.length > 0 && <ul className="list-disc pl-5 mt-1 max-h-56 overflow-y-auto">{message.list.map((l, i) => <li key={i}>{l}</li>)}</ul>}
        </div>
      )}
    </section>
  );
}
