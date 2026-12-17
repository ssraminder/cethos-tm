/** Small text helpers shared by the migration modules. Pure, no I/O. */
import { tokenize } from "../word-diff";

/** Plain comparison form: no placeholders, no formatting marks, one kind of space. */
export function norm(s: string | null | undefined): string {
  return (s ?? "")
    .replace(/\{t?\d+\}|\{\/?[biu]\}|<\/?(?:b|i|u|strong|em)>/g, "")
    .normalize("NFC")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[\u200b\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The words as written (same characters, same encoding), without tags or formatting marks. Use this for text that will be delivered. */
export function plain(s: string | null | undefined): string {
  return (s ?? "").replace(/\{t?\d+\}|\{\/?[biu]\}/g, "").replace(/[ \t\r\n]+/g, " ").trim();
}

export const placeholders = (s: string): string[] => (s.match(/\{t?\d+\}/g) ?? []).sort();

/** Same {N} tags on both sides, each the same number of times. */
export function sameTags(source: string, target: string): boolean {
  const a = placeholders(source);
  const b = placeholders(target);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const words = (s: string) => tokenize(norm(s).toLowerCase()).filter((t) => t.trim());

/** 0-100: share of words two texts have in common, in order. 100 only when the texts are the same. */
export function similarity(a: string, b: string): number {
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return 0;
  if (na === nb) return 100;
  const A = words(na);
  const B = words(nb);
  if (A.length === 0 || B.length === 0) return 0;
  let prev = new Uint16Array(B.length + 1);
  for (let i = 1; i <= A.length; i++) {
    const cur = new Uint16Array(B.length + 1);
    for (let j = 1; j <= B.length; j++) {
      cur[j] = A[i - 1] === B[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return Math.min(99, Math.round((200 * prev[B.length]) / (A.length + B.length)));
}

/** Cheap upper-bound check used to skip lines that cannot match. */
export function bag(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const w of words(s)) m.set(w, (m.get(w) ?? 0) + 1);
  return m;
}
export function bagScore(a: Map<string, number>, b: Map<string, number>): number {
  let common = 0;
  let na = 0;
  let nb = 0;
  for (const n of a.values()) na += n;
  for (const [w, n] of b) { nb += n; common += Math.min(n, a.get(w) ?? 0); }
  return na + nb === 0 ? 0 : (200 * common) / (na + nb);
}

export function sentences(s: string): string[] {
  if (typeof Intl === "undefined" || !("Segmenter" in Intl)) return [s];
  const seg = new Intl.Segmenter(undefined, { granularity: "sentence" });
  return Array.from(seg.segment(s), (x) => x.segment.trim()).filter(Boolean);
}
