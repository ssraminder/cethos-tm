/**
 * Tracked changes between the paper English and the electronic English.
 * Stored as one string: removed words as [-like this-], added words as
 * {+like this+}. Text with no marks is shown as it is (rows compared before
 * the marks were kept).
 */
import { wordDiff, type DiffOp } from "@/lib/ecoa/word-diff";

export type TrackedOp = DiffOp;

const esc = (s: string) => s.replace(/\[-/g, "[ -").replace(/-\]/g, "- ]").replace(/\{\+/g, "{ +").replace(/\+\}/g, "+ }");

/** Joins runs into the stored form; neighbours of the same kind are merged. */
export function markTracked(ops: TrackedOp[]): string {
  const merged: TrackedOp[] = [];
  for (const o of ops) {
    if (!o.text) continue;
    const last = merged[merged.length - 1];
    if (last && last.op === o.op) last.text += o.text;
    else merged.push({ ...o });
  }
  if (!merged.some((o) => o.op !== "eq")) return merged.map((o) => o.text).join("");
  return merged.map((o) => (o.op === "del" ? `[-${esc(o.text)}-]` : o.op === "ins" ? `{+${esc(o.text)}+}` : esc(o.text))).join("");
}

export function parseTracked(s: string): TrackedOp[] {
  const out: TrackedOp[] = [];
  const re = /\[-([\s\S]*?)-\]|\{\+([\s\S]*?)\+\}/g;
  let at = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > at) out.push({ op: "eq", text: s.slice(at, m.index) });
    out.push(m[1] !== undefined ? { op: "del", text: m[1] } : { op: "ins", text: m[2] });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ op: "eq", text: s.slice(at) });
  return out;
}

export const hasTrackedMarks = (s: string) => /\[-[\s\S]*?-\]|\{\+[\s\S]*?\+\}/.test(s);

/** Word-level comparison, removed words first, then what replaced them. */
function diffOrdered(before: string, after: string): string {
  const ops: TrackedOp[] = [];
  let dels: TrackedOp[] = [], ins: TrackedOp[] = [];
  const flush = () => { ops.push(...dels, ...ins); dels = []; ins = []; };
  for (const o of wordDiff(before, after)) {
    if (o.op === "del") dels.push(o); else if (o.op === "ins") ins.push(o); else { flush(); ops.push(o); }
  }
  flush();
  return markTracked(ops);
}

const TAG = /\{\/?[a-z0-9]+\}/gi;
const bare = (s: string) => s.replace(TAG, "").replace(/\s+/g, " ").trim();

/** Our own comparison, for rows the client's report says nothing about. */
export function diffTracked(paper: string, electronic: string): string {
  const before = bare(paper), after = bare(electronic);
  return !before || !after || before === after ? "" : diffOrdered(before, after);
}

/**
 * The client's marks without the formatting tags, which differ on almost
 * every row and hide the words that changed. Empty when only tags differ.
 */
export function wordsOnly(tracked: string): string {
  const ops = parseTracked(tracked);
  if (!/[{}]/.test(ops.filter((o) => o.op !== "eq").map((o) => o.text).join("")) && !TAG.test(tracked)) return tracked;
  return diffTracked(ops.filter((o) => o.op !== "ins").map((o) => o.text).join(""), ops.filter((o) => o.op !== "del").map((o) => o.text).join(""));
}

type Run = { text?: string; font?: { strike?: boolean; underline?: unknown; color?: { argb?: string } } };

/**
 * A cell of the XCompare report's "Tracked Change(s)" column. GlobalLink
 * writes removed words struck through in red and added words underlined in
 * blue; the colour alone is used when the strike or underline is missing.
 */
export function trackedFromCell(v: unknown): string | null {
  const runs = (v as { richText?: Run[] } | null)?.richText;
  if (!Array.isArray(runs)) return null;
  return markTracked(runs.map((r) => {
    const f = r.font ?? {};
    const rgb = (f.color?.argb ?? "").toUpperCase().slice(-6);
    const underlined = !!f.underline && f.underline !== "none";
    const op = f.strike || (!underlined && rgb === "FF0000") ? "del" : underlined || rgb === "00B0F0" ? "ins" : "eq";
    return { op, text: r.text ?? "" } as TrackedOp;
  }));
}

const CLIENT_NOTE = /\s*XCompare note: ([\s\S]*)$/;
/** The client's own note is kept at the end of the row's note. */
export function splitClientNote(note: string): { note: string; client: string } {
  const m = CLIENT_NOTE.exec(note ?? "");
  return m ? { note: note.slice(0, m.index).trim(), client: m[1].trim() } : { note: note ?? "", client: "" };
}
