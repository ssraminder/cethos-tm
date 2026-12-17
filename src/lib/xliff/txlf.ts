/**
 * GlobalLink TXLF (.txlf) support.
 *
 * A .txlf is XLIFF 1.2 written by TransPerfect GlobalLink (Project Director,
 * XCompare), with gs4tr:* extensions: the original file as a skeleton in
 * <header><skl><internal-file>, <group> wrappers per paragraph, per-unit word
 * counts, match scores, <gs4tr:ws> whitespace markers and <alt-trans>
 * previous versions. GlobalLink only accepts the file back if all of that is
 * intact, so ingest uses the plain XLIFF parser and export writes the new
 * translations into the original file, changing nothing else.
 *
 * Segment seq N is the Nth unit parseTxlf() returns; export recomputes that
 * order from the stored original instead of storing unit ids.
 */
import { parseXliff, isLockedUnit, type XliffParseResult } from "./parse";
import { extractInlineTags, findInnerXml, reinsertInlineTags, renumberTargetTags, withoutAltTrans, type InlineTag } from "./tags";

export function parseTxlf(input: Buffer | string): XliffParseResult {
  const text = typeof input === "string" ? input : input.toString("utf8");
  if (!/<xliff\b/i.test(text)) throw new Error("Not a TXLF file: missing <xliff> root.");
  const parsed = parseXliff(text, { skipLocked: true });
  return {
    ...parsed,
    units: parsed.units.map((u) =>
      u.target_text && u.target_tags
        ? { ...u, target_text: renumberTargetTags(u.target_text, u.target_tags, u.source_tags ?? []) }
        : u,
    ),
  };
}

export interface TxlfSegment {
  target_text: string;
  status: string;
  tags?: InlineTag[] | null;
}

export interface TxlfSpliceResult {
  xml: string;
  /** Units whose translation was written or whose state changed. */
  updated: number;
  /** Segment seqs whose target used a {N} placeholder the source does not have. */
  unresolvedTags: number[];
}

const CONFIRMED = new Set(["translated", "reviewed", "locked"]);
const DONE_STATES = new Set(["translated", "final", "signed-off"]);

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The edit stamp GlobalLink itself writes on a changed target. */
function segInfo(now: Date, user: string): string {
  const ts = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return escapeAttr(`<root username="${user}" timestamp="${ts}"/>`);
}

function setAttr(attrs: string, name: string, value: string): string {
  const re = new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*')`);
  if (re.test(attrs)) return attrs.replace(re, ` ${name}="${value}"`);
  return `${attrs} ${name}="${value}"`;
}

/**
 * Write translations into the original TXLF. `segments` is keyed by seq
 * (1-based, in parseTxlf order). Segments with an empty target leave their
 * unit untouched; a target equal to the one already there only has its state
 * raised to "translated" once confirmed.
 */
export function spliceTxlf(
  originalXml: string,
  segments: Map<number, TxlfSegment>,
  opts: { now?: Date; user?: string } = {},
): TxlfSpliceResult {
  const now = opts.now ?? new Date();
  const user = opts.user ?? "Cethos-TM";
  let seq = 0;
  let updated = 0;
  const unresolvedTags: number[] = [];

  const xml = originalXml.replace(
    /<trans-unit\b([^>]*)>([\s\S]*?)<\/trans-unit>/g,
    (full, tuAttrs: string, body: string) => {
      // Mirror parseXliff's unit selection exactly so seq numbers line up.
      if (!/\bid\s*=\s*["'][^"']+["']/i.test(tuAttrs)) return full;
      if (isLockedUnit(tuAttrs)) return full;
      const own = withoutAltTrans(body);
      const sourceInner = findInnerXml(own, "source");
      if (!sourceInner) return full;
      if (!extractInlineTags(sourceInner).plain_text.trim()) return full;
      seq += 1;

      const seg = segments.get(seq);
      const text = seg?.target_text?.trim() ?? "";
      if (!seg || !text) return full;
      const confirmed = CONFIRMED.has(seg.status);

      // The unit's own <target> comes before any <alt-trans>.
      const altAt = body.search(/<alt-trans\b/i);
      const head = altAt >= 0 ? body.slice(0, altAt) : body;
      const tail = altAt >= 0 ? body.slice(altAt) : "";
      const targetMatch = head.match(/<target\b([^>]*)>([\s\S]*?)<\/target>|<target\b([^>]*)\/>/i);

      const existingInner = targetMatch ? (targetMatch[2] ?? "") : null;
      // Numbered like the source, exactly as parseTxlf() hands it out.
      const existing = existingInner !== null ? extractInlineTags(existingInner) : null;
      const existingText = existing
        ? renumberTargetTags(existing.plain_text.trim(), existing.tags, extractInlineTags(sourceInner).tags)
        : null;
      const existingAttrs = targetMatch ? (targetMatch[1] ?? targetMatch[3] ?? "") : "";
      const existingState = existingAttrs.match(/\bstate\s*=\s*["']([^"']+)["']/i)?.[1];

      if (existingText === text) {
        // Same words: only confirm it.
        if (!confirmed || (existingState && DONE_STATES.has(existingState))) return full;
        const newOpen = `<target${setAttr(existingAttrs, "state", "translated")}>`;
        const newHead = head.replace(/<target\b[^>]*>/i, newOpen);
        updated += 1;
        return `<trans-unit${tuAttrs}>${newHead}${tail}</trans-unit>`;
      }

      const tags = seg.tags ?? [];
      const rebuilt = tags.length > 0
        ? reinsertInlineTags(text, tags)
        : reinsertInlineTags(text, []);
      if (rebuilt.unresolved_placeholders.length > 0 || /\{t\d+\}/.test(text)) unresolvedTags.push(seq);

      const state = confirmed ? "translated" : "needs-review-translation";
      const newTarget = `<target gs4tr:seginfo="${segInfo(now, user)}" state="${state}">${rebuilt.xml_inner}</target>`;
      const newHead = targetMatch
        ? head.replace(targetMatch[0], () => newTarget)
        : head.replace(/<\/source>/i, (m) => `${m}\n${newTarget}`);
      const newTuAttrs = setAttr(tuAttrs, "gs4tr:editStatus", "modified");
      updated += 1;
      return `<trans-unit${newTuAttrs}>${newHead}${tail}</trans-unit>`;
    },
  );

  return { xml, updated, unresolvedTags };
}
