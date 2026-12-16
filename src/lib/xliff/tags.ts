/**
 * Inline-tag handling for XLIFF segments.
 *
 * On ingest: replace each inline tag (e.g. <g id="1">, <x id="1"/>, <ph ...>)
 * with a numeric placeholder {N} in the segment's plain text. Store the
 * original XML in segments.meta.tags so we can rebuild the target on export.
 *
 * On export: scan the translator's target_text for {N} markers and substitute
 * the matching original XML back in (preserving the source's tag order is the
 * translator's responsibility — we just round-trip whatever they typed).
 */

export interface InlineTag {
  id: number;            // 1-based, matches placeholder {N}
  original_xml: string;  // exact substring as it appeared in the source XLIFF
  kind: "open" | "close" | "empty";
}

export interface ExtractedSegment {
  plain_text: string;
  tags: InlineTag[];
}

// XLIFF native-code elements (<bpt>, <ept>, <ph>, <it>) carry the original
// markup as escaped text inside them, e.g. <bpt id="0">&lt;u&gt;</bpt>. The
// whole element is one tag: its content must not leak into the
// translator's text. Any other element (<g>, <x/>, <mrk>, ...) is matched
// tag by tag.
const TAG_RE = /<(bpt|ept|ph|it)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1>)|<\/?[\w:-]+(?:\s+[^>]*?)?\/?>/g;

function tagKind(match: string): InlineTag["kind"] {
  if (/^<bpt\b/i.test(match)) return "open";
  if (/^<ept\b/i.test(match)) return "close";
  if (/^<(ph|it)\b/i.test(match)) return "empty";
  return match.endsWith("/>") ? "empty" : match.startsWith("</") ? "close" : "open";
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Extract inline tags from the raw inner XML of a <source> or <target>
 * element. Returns plain text with {N} placeholders and the tag inventory.
 */
export function extractInlineTags(innerXml: string): ExtractedSegment {
  const tags: InlineTag[] = [];
  let id = 0;
  const plain = innerXml.replace(TAG_RE, (match) => {
    id += 1;
    tags.push({ id, original_xml: match, kind: tagKind(match) });
    return `{${id}}`;
  });
  return { plain_text: decodeEntities(plain), tags };
}

/**
 * Find a single XLIFF 1.2 element's inner XML by tag name within a raw block.
 * Returns null if not found.
 */
export function findInnerXml(block: string, tagName: string): string | null {
  const re = new RegExp(`<${tagName}\\b[^>]*?>([\\s\\S]*?)</${tagName}>`, "i");
  const m = block.match(re);
  return m ? m[1] : null;
}

/**
 * Iterate <trans-unit> blocks in a raw XLIFF 1.2 string. Each block is the
 * full XML span including the opening + closing tags.
 */
export function* iterateTransUnits(raw: string): Generator<{ id: string; block: string; approved: boolean; attrs: string }> {
  const re = /<trans-unit\b([^>]*)>([\s\S]*?)<\/trans-unit>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const attrs = m[1];
    const inner = m[2];
    const idMatch = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i);
    const apMatch = attrs.match(/\bapproved\s*=\s*["']yes["']/i);
    yield { id: idMatch ? idMatch[1] : "", block: inner, approved: !!apMatch, attrs };
  }
}

/**
 * The part of a trans-unit body that holds its own <source>/<target>:
 * everything outside <alt-trans> (previous versions, TM matches), whose
 * <target> elements are suggestions, not the unit's translation.
 */
export function withoutAltTrans(block: string): string {
  return block.replace(/<alt-trans\b[\s\S]*?<\/alt-trans>/gi, "");
}

export interface ReinsertResult {
  xml_inner: string;
  unresolved_placeholders: number[];
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Rebuild the inner XML of a <target> by re-inserting original tag XML at the
 * positions of {N} placeholders in the translator's target text. Plain text
 * around placeholders is XML-escaped so it stays valid in the document.
 */
export function reinsertInlineTags(targetText: string, tags: InlineTag[]): ReinsertResult {
  const byId = new Map(tags.map((t) => [t.id, t.original_xml]));
  const unresolved = new Set<number>();

  // Walk the translator's text: escape the plain parts, put the original tag
  // XML back (unescaped) where each {N} placeholder is.
  const parts: string[] = [];
  let i = 0;
  const placeholderRe = /\{(\d+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = placeholderRe.exec(targetText)) !== null) {
    if (m.index > i) parts.push(escapeXml(targetText.slice(i, m.index)));
    const id = Number(m[1]);
    const xml = byId.get(id);
    if (xml) parts.push(xml);
    else {
      unresolved.add(id);
      parts.push(escapeXml(`{${id}}`));
    }
    i = m.index + m[0].length;
  }
  if (i < targetText.length) parts.push(escapeXml(targetText.slice(i)));

  return {
    xml_inner: parts.join(""),
    unresolved_placeholders: Array.from(unresolved),
  };
}

/**
 * Compare placeholder sets between source and target. Returns issues for QA.
 */
export function compareTagSets(sourceText: string, targetText: string): {
  missing_in_target: number[];
  extra_in_target: number[];
} {
  const ids = (s: string) => {
    const out = new Set<number>();
    const re = /\{(\d+)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) out.add(Number(m[1]));
    return out;
  };
  const src = ids(sourceText);
  const tgt = ids(targetText);
  const missing = [...src].filter((x) => !tgt.has(x));
  const extra = [...tgt].filter((x) => !src.has(x));
  return { missing_in_target: missing.sort((a, b) => a - b), extra_in_target: extra.sort((a, b) => a - b) };
}

const xmlId = (xml: string) => xml.match(/^<\/?[\w:-]+\b[^>]*?\bid\s*=\s*["']([^"']+)["']/)?.[1] ?? null;

/**
 * Number a target's placeholders the way its source numbers them. Both sides
 * are numbered in reading order when extracted, so a target that moved or
 * dropped a tag would otherwise point {2} at a different tag than the source
 * does. Tags are paired by their XML id (and kind), then by identical XML;
 * one the source does not have becomes {tN}, so it is visible and is never
 * silently replaced by a source tag.
 */
export function renumberTargetTags(targetText: string, targetTags: InlineTag[], sourceTags: InlineTag[]): string {
  if (targetTags.length === 0) return targetText;
  const free = [...sourceTags];
  const map = new Map<number, string>();
  const take = (t: InlineTag, same: (s: InlineTag) => boolean) => {
    const at = free.findIndex(same);
    if (at < 0) return false;
    map.set(t.id, `{${free[at].id}}`);
    free.splice(at, 1);
    return true;
  };
  for (const t of targetTags) take(t, (s) => s.original_xml === t.original_xml);
  for (const t of targetTags) {
    if (map.has(t.id)) continue;
    const id = xmlId(t.original_xml);
    if (id !== null && take(t, (s) => s.kind === t.kind && xmlId(s.original_xml) === id)) continue;
    map.set(t.id, `{t${t.id}}`);
  }
  return targetText.replace(/\{(\d+)\}/g, (m, n) => map.get(Number(n)) ?? m);
}
