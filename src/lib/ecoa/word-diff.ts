/**
 * Word-level diff for comparing two versions of a translation. Words are
 * found with Intl.Segmenter, which handles scripts without spaces between
 * every word and keeps Indic grapheme clusters (e.g. Devanagari conjuncts)
 * whole. Runs in the browser and on the server, no dependencies.
 */

export type DiffOp = { op: "eq" | "del" | "ins"; text: string };

const wordSeg = typeof Intl !== "undefined" && "Segmenter" in Intl
  ? new Intl.Segmenter(undefined, { granularity: "word" })
  : null;
const graphemeSeg = typeof Intl !== "undefined" && "Segmenter" in Intl
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
  : null;

/** Words, spaces and punctuation as separate tokens; joined they give back the text. */
export function tokenize(text: string): string[] {
  if (!text) return [];
  if (wordSeg) return Array.from(wordSeg.segment(text), (s) => s.segment);
  return text.match(/\s+|[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}]/gu) ?? [text];
}

/** User-perceived characters (grapheme clusters), for length checks. */
export function graphemeLength(text: string): number {
  if (graphemeSeg) {
    let n = 0;
    for (const _ of graphemeSeg.segment(text)) n++;
    return n;
  }
  return Array.from(text).length;
}

const MAX_CELLS = 250_000;

/** Diff of two texts by token (LCS). Very long inputs fall back to delete-all + insert-all. */
export function wordDiff(before: string, after: string): DiffOp[] {
  if (before === after) return before ? [{ op: "eq", text: before }] : [];
  const a = tokenize(before);
  const b = tokenize(after);
  let ops: DiffOp[];
  if (a.length * b.length > MAX_CELLS) {
    ops = [];
    if (before) ops.push({ op: "del", text: before });
    if (after) ops.push({ op: "ins", text: after });
    return ops;
  }
  // Common prefix/suffix first: cheap and keeps the table small.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const n = A.length;
  const m = B.length;
  const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  ops = [];
  const push = (op: DiffOp["op"], text: string) => {
    const last = ops[ops.length - 1];
    if (last && last.op === op) last.text += text;
    else ops.push({ op, text });
  };
  if (pre) push("eq", a.slice(0, pre).join(""));
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { push("eq", A[i]); i++; j++; }
    else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) { push("ins", B[j]); j++; }
    else { push("del", A[i]); i++; }
  }
  if (suf) push("eq", a.slice(a.length - suf).join(""));
  return ops;
}
