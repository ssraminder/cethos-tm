"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase/browser";
import { typedBlob } from "@/lib/jobs/storage-name";
import { finishProjectUploadAction, startProjectUploadAction } from "../actions";

const ACCEPT = [".txlf", ".xliff", ".xlf", ".sdlxliff", ".sdlppx", ".sdlrpx", ".docx", ".xlsx", ".pptx", ".json", ".txt", ".md", ".html", ".htm", ".pdf", ".jpg", ".jpeg", ".png"];
/** These files say which languages they are in. */
const BILINGUAL = /\.(txlf|xliff|xlf|sdlxliff|sdlppx|sdlrpx)$/i;
const known = (name: string) => ACCEPT.some((x) => name.toLowerCase().endsWith(x));
const FIELD = "w-full rounded-md border border-[color:var(--color-slate-200)] bg-white px-3 py-2 text-sm";
const LABEL = "block text-xs font-semibold uppercase tracking-wide text-[color:var(--color-slate-500)] mb-1";
const n = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

interface Line { name: string; state: "waiting" | "working" | "ok" | "error"; text: string }

/** Open .zip files here in the browser and send their contents one by one. */
async function expand(files: File[]): Promise<{ list: File[]; skipped: Line[] }> {
  const list: File[] = [];
  const skipped: Line[] = [];
  for (const f of files) {
    if (!/\.zip$/i.test(f.name)) {
      if (known(f.name)) list.push(f);
      else skipped.push({ name: f.name, state: "error", text: "This kind of file is not supported." });
      continue;
    }
    try {
      const { default: JSZip } = await import("jszip");
      const inside = Object.values((await JSZip.loadAsync(f)).files).filter((e) => !e.dir && known(e.name) && !/(^|\/)(__MACOSX|~\$|\.)/.test(e.name));
      if (inside.length === 0) skipped.push({ name: f.name, state: "error", text: "No supported files in this .zip." });
      for (const e of inside) list.push(new File([await e.async("blob")], e.name.split("/").pop()!));
    } catch {
      skipped.push({ name: f.name, state: "error", text: "This .zip could not be opened." });
    }
  }
  return { list, skipped };
}

export function AddFiles({ projectId, languages, linguists, existing }: {
  projectId: string;
  languages: Array<{ code: string; name: string }>;
  linguists: Array<{ id: string; label: string }>;
  /** Names of the files already in the project. */
  existing: string[];
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);

  async function upload(picked: File[]) {
    if (picked.length === 0 || busy) return;
    setBusy(true);
    const f = new FormData(form.current!);
    const deadline = String(f.get("deadline") ?? "");
    const options = {
      source_lang: String(f.get("source_lang") ?? ""), target_lang: String(f.get("target_lang") ?? ""), assigned_to: String(f.get("assigned_to") ?? ""),
      // Sent with the time zone, so the server stores the time the PM meant.
      deadline: deadline ? new Date(deadline).toISOString() : "",
      qa_enabled: f.get("qa_enabled") === "1", third_party_ai_allowed: f.get("third_party_ai_allowed") === "1",
    };
    const { list, skipped } = await expand(picked);
    const rows: Line[] = [...skipped, ...list.map((x) => ({ name: x.name, state: "waiting" as const, text: "Waiting" }))];
    setLines([...rows]);
    const put = (i: number, patch: Partial<Line>) => { rows[i] = { ...rows[i], ...patch }; setLines([...rows]); };
    const have = new Set(existing);
    const supabase = getBrowserClient();
    for (const [k, file] of list.entries()) {
      const i = skipped.length + k;
      if (have.has(file.name)) { put(i, { state: "error", text: "Already in this project, so it was not added again." }); continue; }
      if (!BILINGUAL.test(file.name) && (!options.source_lang || !options.target_lang)) { put(i, { state: "error", text: "Choose the languages above, then add this file again." }); continue; }
      if (file.size > 50 * 1024 * 1024) { put(i, { state: "error", text: "Larger than 50 MB." }); continue; }
      put(i, { state: "working", text: "Uploading" });
      try {
        const start = await startProjectUploadAction(projectId, file.name);
        if (!start.ok) throw new Error(start.error);
        const { error } = await supabase.storage.from("cat-source-files").uploadToSignedUrl(start.path, start.token, typedBlob(file));
        if (error) throw new Error(error.message);
        put(i, { text: "Reading" });
        const res = await finishProjectUploadAction(projectId, start.path, file.name, options);
        if (!res.ok) throw new Error(res.error);
        have.add(file.name);
        const j = res.job;
        const tags = [j.tags_placed ? `tags put back in ${n(j.tags_placed, "row")}` : "", j.tags_to_check ? `check the tags in ${n(j.tags_to_check, "row")}` : ""].filter(Boolean).join(", ");
        put(i, { state: "ok", text: `${j.source_lang} → ${j.target_lang}, ${n(j.segments, "row")}, ${n(j.words, "word")}${tags ? `, ${tags}` : ""}` });
      } catch (e) {
        put(i, { state: "error", text: e instanceof Error ? e.message : "Upload failed." });
      }
    }
    setBusy(false);
    if (input.current) input.current.value = "";
    router.refresh();
  }

  const done = lines.filter((l) => l.state === "ok" || l.state === "error").length;
  return (
    <section className="bg-white rounded-xl border border-[color:var(--color-border)] p-5 mb-6" aria-labelledby="add-files">
      <h2 id="add-files" className="text-sm font-bold text-[color:var(--color-navy)]">Add files</h2>
      <p className="text-xs text-[color:var(--color-slate-500)] mt-1 mb-4">Each file becomes a job in this project, with the settings below. Choose them first, then add the files.</p>
      <form ref={form} onSubmit={(e) => e.preventDefault()}>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {(["source_lang", "target_lang"] as const).map((name) => (
            <div key={name}>
              <label htmlFor={name} className={LABEL}>{name === "source_lang" ? "Source language" : "Target language"}</label>
              <select id={name} name={name} defaultValue="" disabled={busy} className={FIELD}>
                <option value="">Taken from the file</option>
                {languages.map((l) => <option key={l.code} value={l.code}>{l.name} ({l.code})</option>)}
              </select>
            </div>
          ))}
          <div>
            <label htmlFor="assigned_to" className={LABEL}>Linguist</label>
            <select id="assigned_to" name="assigned_to" defaultValue="" disabled={busy} className={FIELD}>
              <option value="">Assign later</option>
              {linguists.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="deadline" className={LABEL}>Deadline</label>
            <input id="deadline" name="deadline" type="datetime-local" disabled={busy} className={FIELD} />
          </div>
        </div>
        <p className="text-xs text-[color:var(--color-slate-500)] mt-2">.txlf, XLIFF and SDL files carry their own languages. Choose the languages for Word, Excel and other files.</p>
        <div className="flex flex-wrap gap-x-6 gap-y-2 mt-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" name="qa_enabled" value="1" defaultChecked disabled={busy} /> QA before delivery</label>
          <label className="flex items-center gap-2"><input type="checkbox" name="third_party_ai_allowed" value="1" disabled={busy} /> Allow third-party AI <span className="text-xs text-[color:var(--color-slate-500)]">(only if the client permits it)</span></label>
        </div>
      </form>
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void upload([...e.dataTransfer.files]); }}
        className="mt-4 rounded-lg border-2 border-dashed border-[color:var(--color-slate-300)] p-5 text-center"
      >
        <label htmlFor="project-files" className="text-sm font-semibold text-[color:var(--color-navy)]">Drop files here, or choose them</label>
        <p className="text-xs text-[color:var(--color-slate-500)] mt-1 mb-3">Any number at once. A .zip is opened for you. Up to 50 MB a file.</p>
        <input id="project-files" ref={input} type="file" multiple accept={[...ACCEPT, ".zip"].join(",")} disabled={busy}
          onChange={(e) => void upload([...(e.target.files ?? [])])} className="text-sm mx-auto max-w-full file:mr-3 file:rounded-md file:border-0 file:bg-[color:var(--color-navy)] file:px-3 file:py-2 file:font-semibold file:text-white" />
      </div>
      {lines.length > 0 && (
        <div aria-live="polite" className="mt-4">
          <p className="text-xs font-semibold text-[color:var(--color-slate-600)] mb-1">{busy ? `${done} of ${lines.length} done. Keep this page open.` : `${lines.filter((l) => l.state === "ok").length} of ${n(lines.length, "file")} added.`}</p>
          <ul className="text-sm max-h-72 overflow-y-auto divide-y divide-[color:var(--color-border-soft)]">
            {lines.map((l, i) => (
              <li key={`${l.name}-${i}`} className="py-1.5 flex gap-3 justify-between">
                <span className="break-all">{l.name}</span>
                <span className={`shrink-0 max-w-[60%] text-right ${l.state === "error" ? "text-[color:var(--color-rose-600)]" : l.state === "ok" ? "text-[color:var(--color-emerald-700)]" : "text-[color:var(--color-slate-500)]"}`}>{l.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
