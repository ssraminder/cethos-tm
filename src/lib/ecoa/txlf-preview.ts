/**
 * In-context preview model for GlobalLink .txlf jobs (eCOA screens).
 *
 * A GlobalLink TXLF carries the original file as a skeleton in
 * <header><skl><internal-file>. Each translatable paragraph is replaced there
 * by U+FFFC{<group id>}U+FFFC, where <group id> is the id of an innermost
 * <group> in the body (e.g. "paragraph-1-5"). A group holds one or more
 * <trans-unit>s (sentences after segmentation), with <gs4tr:ws> whitespace
 * between them. For Clinical ink Lunexis-style files the skeleton is JSON:
 * id keys whose values are HTML fragments around the placeholders.
 *
 * This module turns the original file into a list of preview entries (one
 * per JSON string that holds a placeholder), each a sequence of parts:
 * static HTML from the skeleton, plain text (locked units, whitespace), and
 * references to editable segments by seq. The editor fills those references
 * with live source/target text in the browser.
 *
 * Segment seq numbers follow exactly the unit selection of parseXliff /
 * spliceTxlf (skip units without id, locked units, empty sources), so they
 * match the job's segments without storing anything extra.
 */
import { isLockedUnit } from "@/lib/xliff/parse";
import { extractInlineTags, findInnerXml, withoutAltTrans, type InlineTag } from "@/lib/xliff/tags";

export type PreviewPart =
  | { t: "html"; v: string }
  | { t: "text"; v: string }
  | { t: "seg"; seq: number };

export interface PreviewEntry {
  /** JSON key path of the value, e.g. "d3ea257b_…" or "screens[0].title". */
  key: string;
  /** Enclosing <group restype="x-page"> id, if any. */
  page?: string;
  parts: PreviewPart[];
}

export interface TxlfPreviewModel {
  /** gs4tr context_url (GlobalLink XCompare), shown as a link only. */
  contextUrl?: string;
  entries: PreviewEntry[];
  /** Number of segments referenced; should equal the job's segment count. */
  segmentCount: number;
  /** Set when the skeleton could not be read as JSON (entries fall back to one per group). */
  warning?: string;
  /**
   * The target each segment had in the file as GlobalLink sent it (previous
   * approved translation or pre-fill), by seq; "" when it had none. With {N}
   * placeholders for inline tags, like segment text. Used to show changes.
   */
  incoming: Record<number, string>;
}

const PLACEHOLDER_RE = /￼\{([^}￼]+)\}￼/g;

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function readAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name.replace(/[:.-]/g, "\\$&")}\\s*=\\s*("([^"]*)"|'([^']*)')`);
  const m = attrs.match(re);
  if (!m) return undefined;
  return decodeXmlEntities(m[2] ?? m[3] ?? "");
}

/** The skeleton text from <header><skl><internal-file>, decoded. */
export function readTxlfSkeleton(xml: string): string | null {
  const m = xml.match(/<internal-file\b([^>]*)>([\s\S]*?)<\/internal-file>/i);
  if (!m) return null;
  const form = readAttr(m[1], "form");
  if (form === "base64") return Buffer.from(m[2].trim(), "base64").toString("utf8");
  return decodeXmlEntities(m[2]);
}

interface UnitInfo {
  start: number;
  seq: number | null;
  /** Text for units that are not segments (locked): target if any, else source. */
  fixedText: string;
  /** Target as received, with {N} tag placeholders ("" if none). */
  incoming: string;
  wsBefore: string;
  wsAfter: string;
}

function plain(inner: string | null): string {
  return inner === null ? "" : extractInlineTags(inner).plain_text;
}

function scanUnits(xml: string): UnitInfo[] {
  const out: UnitInfo[] = [];
  let seq = 0;
  const re = /<trans-unit\b([^>]*)>([\s\S]*?)<\/trans-unit>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const hasId = /\bid\s*=\s*["'][^"']+["']/i.test(attrs);
    const own = withoutAltTrans(body);
    const src = findInnerXml(own, "source");
    const srcPlain = plain(src).trim();
    let unitSeq: number | null = null;
    if (hasId && !isLockedUnit(attrs) && src && srcPlain) {
      seq += 1;
      unitSeq = seq;
    }
    const tgtPlain = plain(findInnerXml(own, "target")).trim();
    let wsBefore = "";
    let wsAfter = "";
    for (const w of body.matchAll(/<gs4tr:ws\b([^>]*)>([\s\S]*?)<\/gs4tr:ws>/gi)) {
      const pos = readAttr(w[1], "pos");
      const text = decodeXmlEntities(w[2]);
      if (pos === "before") wsBefore += text;
      else wsAfter += text;
    }
    out.push({ start: m.index, seq: unitSeq, fixedText: tgtPlain || srcPlain, incoming: tgtPlain, wsBefore, wsAfter });
  }
  return out;
}

interface GroupInfo {
  id: string;
  page?: string;
  jsonContext?: string;
  contextUrl?: string;
  parts: PreviewPart[];
}

function scanGroups(xml: string, units: UnitInfo[]): Map<string, GroupInfo> {
  // Page groups, by start offset, to tell each paragraph which page it is on.
  const pages: Array<{ start: number; id: string }> = [];
  for (const p of xml.matchAll(/<group\b([^>]*)>/g)) {
    if (readAttr(p[1], "restype") === "x-page") {
      const id = readAttr(p[1], "id");
      if (id) pages.push({ start: p.index!, id });
    }
  }

  const groups = new Map<string, GroupInfo>();
  // Innermost groups: no nested <group> between open and close.
  const re = /<group\b([^>]*)>((?:(?!<group\b)[\s\S])*?)<\/group>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const id = readAttr(m[1], "id");
    if (!id) continue;
    const start = m.index;
    const end = start + m[0].length;
    const inside = units.filter((u) => u.start > start && u.start < end);
    if (inside.length === 0) continue;

    let jsonContext: string | undefined;
    let contextUrl: string | undefined;
    const ua = readAttr(m[1], "gs4tr:user-attributes");
    if (ua) {
      jsonContext = readAttr(ua.replace(/^\s*<attrs\b/, " ").replace(/\/?>\s*$/, ""), "json-context");
      contextUrl = readAttr(ua.replace(/^\s*<attrs\b/, " ").replace(/\/?>\s*$/, ""), "context_url");
    }

    const parts: PreviewPart[] = [];
    for (const u of inside) {
      if (u.wsBefore) parts.push({ t: "text", v: u.wsBefore });
      parts.push(u.seq !== null ? { t: "seg", seq: u.seq } : { t: "text", v: u.fixedText });
      if (u.wsAfter) parts.push({ t: "text", v: u.wsAfter });
    }
    const page = [...pages].reverse().find((p) => p.start < start)?.id;
    groups.set(id, { id, page, jsonContext, contextUrl, parts });
  }
  return groups;
}

/** Split a skeleton string into static HTML and group-placeholder parts. */
function expand(value: string, groups: Map<string, GroupInfo>): { parts: PreviewPart[]; used: string[] } {
  const parts: PreviewPart[] = [];
  const used: string[] = [];
  let i = 0;
  for (const m of value.matchAll(PLACEHOLDER_RE)) {
    if (m.index! > i) parts.push({ t: "html", v: value.slice(i, m.index) });
    const g = groups.get(m[1]);
    if (g) {
      parts.push(...g.parts);
      used.push(g.id);
    } else {
      parts.push({ t: "text", v: `[missing ${m[1]}]` });
    }
    i = m.index! + m[0].length;
  }
  if (i < value.length) parts.push({ t: "html", v: value.slice(i) });
  return { parts, used };
}

function pathKey(path: Array<string | number>): string {
  return path
    .map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? p : `.${p}`))
    .join("");
}

export function buildTxlfPreview(xml: string): TxlfPreviewModel {
  const units = scanUnits(xml);
  const groups = scanGroups(xml, units);
  const contextUrl = [...groups.values()].find((g) => g.contextUrl)?.contextUrl;
  const segmentCount = units.filter((u) => u.seq !== null).length;
  const skeleton = readTxlfSkeleton(xml);

  const entries: PreviewEntry[] = [];
  const usedGroups = new Set<string>();
  let warning: string | undefined;

  let parsed: unknown = undefined;
  if (skeleton) {
    try {
      parsed = JSON.parse(skeleton);
    } catch {
      warning = "The original file inside the TXLF is not JSON; showing one entry per paragraph.";
    }
  } else {
    warning = "The TXLF has no embedded original file; showing one entry per paragraph.";
  }

  if (parsed !== undefined) {
    const walk = (node: unknown, path: Array<string | number>) => {
      if (typeof node === "string") {
        if (!PLACEHOLDER_RE.test(node)) return;
        PLACEHOLDER_RE.lastIndex = 0;
        const { parts, used } = expand(node, groups);
        used.forEach((g) => usedGroups.add(g));
        entries.push({ key: pathKey(path), page: groups.get(used[0] ?? "")?.page, parts });
      } else if (Array.isArray(node)) {
        node.forEach((v, i) => walk(v, [...path, i]));
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) walk(v, [...path, k]);
      }
    };
    walk(parsed, []);
  }

  // Groups the skeleton did not reach (or no skeleton): one entry each.
  for (const g of groups.values()) {
    if (usedGroups.has(g.id)) continue;
    entries.push({ key: g.jsonContext?.replace(/^\//, "") || g.id, page: g.page, parts: g.parts });
  }

  const incoming: Record<number, string> = {};
  for (const u of units) if (u.seq !== null) incoming[u.seq] = u.incoming;

  return { contextUrl, entries, segmentCount, warning, incoming };
}

/**
 * Display form of a segment's inline tags, by placeholder number: the native
 * code a GlobalLink <bpt>/<ept>/<ph>/<it> carries (e.g. "<u>"), and nothing
 * for structural tags such as <g>/<x/>. The browser sanitizes the result.
 */
export function tagDisplayHtml(tags: InlineTag[] | null | undefined): Record<number, string> {
  const out: Record<number, string> = {};
  for (const t of tags ?? []) {
    const m = t.original_xml.match(/^<(bpt|ept|ph|it)\b[^>]*>([\s\S]*?)<\/\1>$/i);
    out[t.id] = m ? decodeXmlEntities(m[2]) : "";
  }
  return out;
}
