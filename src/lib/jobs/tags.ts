/**
 * Formatting tags ({1}, {2}, …) in a translation: are they all there, are they
 * in the right place, and where do missing ones go?
 *
 * Pure and shared: uploads, the editor (in the browser), saving, QA, migration
 * packages and delivery all use these two functions, so they always agree.
 */

export type TagKind = "open" | "close" | "empty";
export type TagKinds = Record<string, TagKind>;

/** Tag id → kind, from the inventory kept in segments.meta.tags. */
export function tagKinds(inventory: unknown): TagKinds {
  const out: TagKinds = {};
  for (const t of Array.isArray(inventory) ? (inventory as Array<{ id?: unknown; kind?: unknown }>) : []) {
    if (t && (t.kind === "open" || t.kind === "close" || t.kind === "empty")) out[String(t.id)] = t.kind;
  }
  return out;
}

export interface TagProblem {
  /** Tags missing or extra (false: all there, but in the wrong place). */
  inventory: boolean;
  /** "major" = probably wrong, a person should look; "critical" = wrong. */
  severity: "critical" | "major";
  message: string;
}

const TAG = /\{(t?\d+)\}/g;
const WORD = /[\p{L}\p{N}]/u;
const hasWords = (s: string) => WORD.test(s);
const show = (ids: string[]) => ids.map((i) => `{${i}}`).join(" ");

interface Tok { id: string; start: number; end: number }
const tokens = (s: string): Tok[] => Array.from(s.matchAll(TAG), (m) => ({ id: m[1], start: m.index, end: m.index + m[0].length }));
const noTags = (s: string) => s.replace(TAG, "");

/** The words of a text, ignoring tags and how the spaces around them fall. */
export const wordsOnly = (s: string) => noTags(s).replace(/\s+/g, " ").trim();
export const hasTags = (s: string) => tokens(s).length > 0;

interface Pair { open: string; close: string; inner: string; hasText: boolean; wraps: boolean; textOutside: boolean }
interface Single { id: string; lead: boolean; trail: boolean }

/** Tag pairs (innermost first) and stand-alone tags of the source. */
function readSource(source: string, kinds: TagKinds): { pairs: Pair[]; singles: Single[]; order: string[] } {
  const toks = tokens(source);
  const open: Tok[] = [];
  const pairs: Pair[] = [];
  const paired = new Set<string>();
  for (const t of toks) {
    if (kinds[t.id] === "open") open.push(t);
    else if (kinds[t.id] === "close" && open.length > 0) {
      const o = open.pop()!;
      const inner = source.slice(o.end, t.start);
      const textOutside = hasWords(noTags(source.slice(0, o.start))) || hasWords(noTags(source.slice(t.end)));
      const wraps = noTags(source.slice(0, o.start)).trim() === "" && noTags(source.slice(t.end)).trim() === "";
      pairs.push({ open: o.id, close: t.id, inner, hasText: noTags(inner).trim() !== "", wraps, textOutside });
      paired.add(o.id).add(t.id);
    }
  }
  const singles = toks.filter((t) => !paired.has(t.id)).map((t) => ({
    id: t.id,
    lead: !hasWords(noTags(source.slice(0, t.start))),
    trail: !hasWords(noTags(source.slice(t.end))),
  }));
  return { pairs, singles, order: toks.map((t) => t.id) };
}

function pairProblem(p: Pair, target: string, at: Map<string, Tok>): TagProblem | null {
  const o = at.get(p.open)!;
  const c = at.get(p.close)!;
  const bad = (message: string, severity: TagProblem["severity"] = "critical"): TagProblem => ({ inventory: false, severity, message });
  if (c.start < o.start) return bad(`{${p.close}} comes before {${p.open}}; they are the wrong way round.`);
  if (p.hasText && noTags(target.slice(o.end, c.start)).trim() === "") return bad(`There is no text between {${p.open}} and {${p.close}}. Put them around the same words as in the source.`);
  const outside = hasWords(noTags(target.slice(0, o.start))) || hasWords(noTags(target.slice(c.end)));
  if (p.wraps && outside) return bad(`{${p.open}} and {${p.close}} go around the whole text, as in the source.`);
  if (!p.wraps && p.textOutside && !outside) return bad(`{${p.open}} and {${p.close}} go around part of the text only, as in the source.`, "major");
  return null;
}

/** What is wrong with the tags of a translation, or null. An empty translation has no problem yet. */
export function checkTags(source: string, target: string, kinds: TagKinds = {}): TagProblem | null {
  if (!target.trim()) return null;
  const src = tokens(source).map((t) => t.id);
  const tgt = tokens(target);
  const count = (ids: string[]) => { const m = new Map<string, number>(); for (const i of ids) m.set(i, (m.get(i) ?? 0) + 1); return m; };
  const a = count(src);
  const b = count(tgt.map((t) => t.id));
  const missing = [...a].filter(([id, n]) => (b.get(id) ?? 0) < n).map(([id]) => id);
  const extra = [...b].filter(([id, n]) => (a.get(id) ?? 0) < n).map(([id]) => id);
  if (missing.length || extra.length) {
    return {
      inventory: true, severity: "critical",
      message: [missing.length ? `Tags missing: ${show(missing)}.` : "", extra.length ? `Tags not in the source, or used too often: ${show(extra)}.` : ""].filter(Boolean).join(" "),
    };
  }
  if (src.length === 0 || new Set(src).size !== src.length) return null;

  const at = new Map(tgt.map((t) => [t.id, t]));
  const { pairs, singles } = readSource(source, kinds);
  const found: TagProblem[] = [];
  for (const p of pairs) { const x = pairProblem(p, target, at); if (x) found.push(x); }
  for (const p of pairs) for (const q of pairs) {
    const [po, pc, qo, qc] = [p.open, p.close, q.open, q.close].map((id) => at.get(id)!.start);
    if (po < qo && qo < pc && pc < qc) found.push({ inventory: false, severity: "critical", message: `The tags {${p.open}}…{${p.close}} and {${q.open}}…{${q.close}} overlap. One pair has to be inside the other, as in the source.` });
  }
  for (const s of singles) {
    if (s.lead || s.trail) continue;
    const t = at.get(s.id)!;
    if (!hasWords(noTags(target.slice(0, t.start))) || !hasWords(noTags(target.slice(t.end)))) {
      found.push({ inventory: false, severity: "major", message: `{${s.id}} stands between words in the source. Check where it goes here.` });
    }
  }
  return found.find((f) => f.severity === "critical") ?? found[0] ?? null;
}

function dropTags(s: string, keep: Set<string>): string {
  for (;;) {
    const t = tokens(s).find((x) => !keep.has(x.id));
    if (!t) return s.trim();
    let before = s.slice(0, t.start);
    const after = s.slice(t.end);
    if (/\s$/.test(before) && (/^\s/.test(after) || after === "")) before = before.slice(0, -1);
    s = before + after;
  }
}

/** Where `needle` stands as a whole word or number; only counts when there is exactly one. */
function onlyPlace(hay: string, needle: string): number {
  let found = -1;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    const prev = [...hay.slice(0, i)].pop() ?? "";
    const next = hay.slice(i + needle.length);
    if ((WORD.test(prev) && WORD.test(needle[0])) || (/^[\p{L}\p{N}\p{M}]/u.test(next) && WORD.test(needle[needle.length - 1]))) continue;
    if (found >= 0) return -1;
    found = i;
  }
  return found;
}

/**
 * Give a translation exactly the source's tags. The words never change.
 * Tags around the whole text go around the whole text; correct tags stay where
 * they are; a tag around a name or number goes around it again. `sure` is false
 * when a tag's place cannot be known: those tags stand together at the end and
 * checkTags() keeps reporting them until someone puts them in place.
 */
export function placeTags(source: string, target: string, kinds: TagKinds = {}): { text: string; sure: boolean } {
  if (!target.trim() || !checkTags(source, target, kinds)) return { text: target, sure: true };
  const { pairs, singles, order } = readSource(source, kinds);
  if (new Set(order).size !== order.length) return { text: target, sure: false };

  const toks = tokens(target);
  const once = (id: string) => toks.filter((t) => t.id === id).length === 1;
  const at = new Map(toks.map((t) => [t.id, t]));
  const inner = pairs.filter((p) => !p.wraps);
  const middle = singles.filter((s) => !s.lead && !s.trail);
  const keep = new Set<string>();
  for (const p of inner) if (once(p.open) && once(p.close) && !pairProblem(p, target, at)) keep.add(p.open).add(p.close);
  for (const s of middle) {
    const t = at.get(s.id);
    if (t && once(s.id) && hasWords(noTags(target.slice(0, t.start))) && hasWords(noTags(target.slice(t.end)))) keep.add(s.id);
  }

  let body = dropTags(target, keep);
  const homeless = new Set<string>(middle.filter((s) => !keep.has(s.id)).map((s) => s.id));
  for (const p of inner) {
    if (keep.has(p.open)) continue;
    const anchor = p.inner.trim();
    const i = hasWords(noTags(anchor)) && onlyPlace(noTags(source), noTags(anchor)) >= 0 ? onlyPlace(body, anchor) : -1;
    if (i >= 0) body = `${body.slice(0, i)}{${p.open}}${anchor}{${p.close}}${body.slice(i + anchor.length)}`;
    else homeless.add(p.open).add(p.close);
  }
  body += order.filter((id) => homeless.has(id)).map((id) => `{${id}}`).join("");

  // Tags before the first word and after the last one, spaced as in the source.
  const placed = new Set([...inner.flatMap((p) => [p.open, p.close]), ...middle.map((s) => s.id)]);
  const edge = (s: string) => s.replace(TAG, (m, id: string) => (placed.has(id) ? "" : m));
  const first = source.match(/^(?:\s*\{t?\d+\})+\s*/)?.[0] ?? "";
  const rest = source.slice(first.length);
  const last = rest.match(/\s*(?:\{t?\d+\}\s*)+$/)?.[0] ?? "";
  let text = `${edge(first).trimStart()}${body}${edge(last).trimEnd()}`;

  // A lone tag next to punctuation at an edge is in neither run; add it at its end of the text.
  const have = new Set(tokens(text).map((t) => t.id));
  for (const s of singles) if (!have.has(s.id)) text = s.lead ? `{${s.id}}${text}` : `${text}{${s.id}}`;
  const left = checkTags(source, text, kinds);
  if (left?.inventory) return { text: target, sure: false };
  return { text, sure: homeless.size === 0 && !left };
}
