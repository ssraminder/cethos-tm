"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase/browser";
import { compareAction, confirmMatchingAction, draftBatchAction, finishUploadAction, startUploadAction } from "../actions";

const BTN = "px-3 py-2 text-sm font-semibold rounded-md disabled:opacity-50 disabled:cursor-not-allowed";
const PRIMARY = `${BTN} bg-[color:var(--color-navy)] text-white hover:bg-[color:var(--color-navy-700)]`;
const SECONDARY = `${BTN} border border-[color:var(--color-slate-200)] bg-white hover:bg-[color:var(--color-slate-50)]`;

const MIME: Record<string, string> = {
  txlf: "application/x-xliff+xml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const ext = (n: string) => n.split(".").pop()?.toLowerCase() ?? "";
const AS_LABEL: Record<string, string> = {
  file: "File to translate", paper_source: "Paper English", paper_target: "Validated translation",
  xcompare_report: "XCompare report", instructions: "Instructions or other",
};

interface Line { name: string; state: "waiting" | "working" | "ok" | "error"; text: string }

/** Open .zip files here in the browser and send their contents one by one. */
async function expand(files: File[]): Promise<{ list: File[]; skipped: Line[] }> {
  const list: File[] = [];
  const skipped: Line[] = [];
  for (const f of files) {
    if (ext(f.name) !== "zip") { list.push(f); continue; }
    try {
      const { default: JSZip } = await import("jszip");
      const zip = await JSZip.loadAsync(f);
      const inside = Object.values(zip.files).filter((e) => !e.dir && ext(e.name) in MIME && !/(^|\/)(__MACOSX|~\$|\.)/.test(e.name));
      if (inside.length === 0) skipped.push({ name: f.name, state: "error", text: "No .txlf, .docx or .xlsx files in this .zip." });
      for (const e of inside) list.push(new File([await e.async("blob")], e.name.split("/").pop()!));
    } catch {
      skipped.push({ name: f.name, state: "error", text: "This .zip could not be opened." });
    }
  }
  return { list, skipped };
}

export function Workspace({ packageId, files, references, compared, toDraft, matching, aiAllowed }: {
  packageId: string; files: number; references: number; compared: boolean; toDraft: number; matching: number; aiAllowed: boolean;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState<null | "upload" | "compare" | "draft" | "confirm">(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef(false);

  async function upload(picked: File[]) {
    if (picked.length === 0 || busy) return;
    setBusy("upload");
    setMessage(null);
    const { list, skipped } = await expand(picked);
    const rows: Line[] = [...skipped, ...list.map((f) => ({ name: f.name, state: "waiting" as const, text: "Waiting" }))];
    setLines([...rows]);
    const put = (i: number, patch: Partial<Line>) => { rows[i] = { ...rows[i], ...patch }; setLines([...rows]); };
    const supabase = getBrowserClient();
    for (const [k, file] of list.entries()) {
      const i = skipped.length + k;
      const type = MIME[ext(file.name)];
      if (!type) { put(i, { state: "error", text: "Not a .txlf, .docx, .xlsx or .zip file." }); continue; }
      put(i, { state: "working", text: "Uploading" });
      try {
        const start = await startUploadAction(packageId, file.name);
        if (!start.ok) throw new Error(start.error);
        const { error } = await supabase.storage.from("cat-source-files").uploadToSignedUrl(start.path, start.token, file, { contentType: type });
        if (error) throw new Error(error.message);
        put(i, { text: "Reading" });
        const res = await finishUploadAction(packageId, start.path, file.name);
        if (!res.ok) throw new Error(res.error);
        const a = res.added[0];
        put(i, a.ok ? { state: "ok", text: `${AS_LABEL[a.as]}, ${a.detail}` } : { state: "error", text: a.error });
      } catch (e) {
        put(i, { state: "error", text: e instanceof Error ? e.message : "Upload failed." });
      }
    }
    setBusy(null);
    if (input.current) input.current.value = "";
    router.refresh();
  }

  async function compare() {
    setBusy("compare");
    setMessage(null);
    const res = await compareAction(packageId);
    setMessage(res.ok
      ? { ok: true, text: `Compared ${res.summary.rows} rows in ${res.summary.files} file${res.summary.files === 1 ? "" : "s"}: ${res.summary.keep} match the validated translation, ${res.summary.edit} were set to it, ${res.summary.review} need a linguist.` }
      : { ok: false, text: res.error });
    setBusy(null);
    router.refresh();
  }

  async function draft() {
    setBusy("draft");
    setMessage(null);
    stop.current = false;
    let drafted = 0;
    let failed = 0;
    setProgress({ done: 0, total: toDraft });
    for (;;) {
      const res = await draftBatchAction(packageId);
      if (!res.ok) { setMessage({ ok: false, text: `${res.error}${drafted ? ` ${drafted} rows were drafted before this.` : ""}` }); break; }
      drafted += res.drafted;
      failed += res.failed;
      setProgress({ done: toDraft - res.remaining, total: toDraft });
      if (res.remaining === 0 || stop.current) {
        setMessage({ ok: true, text: `${drafted} row${drafted === 1 ? "" : "s"} drafted${failed ? `, ${failed} left for the linguist to translate` : ""}${res.remaining ? `. Stopped with ${res.remaining} to go` : ""}. Every draft waits for the linguist's confirmation.` });
        break;
      }
    }
    setProgress(null);
    setBusy(null);
    router.refresh();
  }

  async function confirmMatching() {
    setBusy("confirm");
    const res = await confirmMatchingAction(packageId);
    setMessage(res.ok ? { ok: true, text: `${res.confirmed} matching rows confirmed.` } : { ok: false, text: res.error });
    setBusy(null);
    router.refresh();
  }

  return (
    <section className="bg-white rounded-xl border border-[color:var(--color-border)] p-5 mb-6 space-y-4" aria-label="Work on this package">
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void upload([...e.dataTransfer.files]); }}
        className="rounded-lg border-2 border-dashed border-[color:var(--color-slate-300)] p-5 text-center"
      >
        <label htmlFor="files" className="text-sm font-semibold text-[color:var(--color-navy)]">Add files</label>
        <p className="text-xs text-[color:var(--color-slate-500)] mt-1 mb-3">
          Drop everything here: the .txlf files, the paper English and the validated translation (.docx), and the XCompare reports (.xlsx). A .zip is opened for you.
        </p>
        <input id="files" ref={input} type="file" multiple accept=".txlf,.docx,.xlsx,.zip" disabled={!!busy}
          onChange={(e) => void upload([...(e.target.files ?? [])])} className="text-sm mx-auto" />
      </div>
      {lines.length > 0 && (
        <ul className="text-sm max-h-64 overflow-y-auto divide-y divide-[color:var(--color-border-soft)]" aria-live="polite">
          {lines.map((l, i) => (
            <li key={`${l.name}-${i}`} className="py-1.5 flex gap-3 justify-between">
              <span className="break-all">{l.name}</span>
              <span className={`shrink-0 max-w-[55%] text-right ${l.state === "error" ? "text-[color:var(--color-rose-600)]" : l.state === "ok" ? "text-[color:var(--color-emerald-700)]" : "text-[color:var(--color-slate-500)]"}`}>{l.text}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={compared ? SECONDARY : PRIMARY} disabled={!!busy || files === 0} onClick={compare}>
          {busy === "compare" ? "Comparing…" : compared ? "Compare again" : "Compare"}
        </button>
        {compared && (
          <button type="button" className={PRIMARY} disabled={!!busy || !aiAllowed || toDraft === 0} onClick={draft}>
            {busy === "draft" ? "Drafting…" : `Draft ${toDraft} open row${toDraft === 1 ? "" : "s"} with AI`}
          </button>
        )}
        {busy === "draft" && <button type="button" className={SECONDARY} onClick={() => { stop.current = true; }}>Stop after this batch</button>}
        {compared && matching > 0 && (
          <button type="button" className={SECONDARY} disabled={!!busy} onClick={confirmMatching}>Confirm {matching} matching row{matching === 1 ? "" : "s"}</button>
        )}
        {files === 0 && <span className="text-xs text-[color:var(--color-slate-500)]">Add at least one .txlf file to compare.</span>}
        {files > 0 && references === 0 && <span className="text-xs text-[color:var(--color-amber-600)]">No paper documents or reports yet, so rows can&apos;t be checked.</span>}
        {compared && !aiAllowed && toDraft > 0 && <span className="text-xs text-[color:var(--color-slate-500)]">AI drafting is off for this package. The linguist can translate these rows.</span>}
      </div>
      {progress && (
        <div role="status" className="text-xs text-[color:var(--color-slate-600)]">
          <div className="h-1.5 rounded-full bg-[color:var(--color-slate-100)] overflow-hidden mb-1"><div className="h-full bg-[color:var(--color-emerald-500)]" style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} /></div>
          {progress.done} of {progress.total} rows. Keep this page open.
        </div>
      )}
      {message && <p role="status" className={`text-sm ${message.ok ? "text-[color:var(--color-emerald-700)]" : "text-[color:var(--color-rose-600)]"}`}>{message.text}</p>}
    </section>
  );
}
