/**
 * Reading what a migration is checked against: the paper questionnaires
 * (.docx, English and the validated translation) and GlobalLink's
 * "Master XCompare" report (.xlsx).
 */
import mammoth from "mammoth";
import JSZip from "jszip";
import { norm } from "./text";
import { trackedFromCell } from "./tracked";

export type ReferenceKind = "paper_source" | "paper_target" | "xcompare_report" | "instructions";

/** One paragraph or table cell. Bold, italic and underline are kept as {b}{i}{u} marks. */
export type PaperLine = { t: string };

export interface ReportRow {
  id: string;
  source: string;
  paper: string;
  tracked: string;
  similarity: number;
  note: string;
}
export interface ReportContent {
  rows: ReportRow[];
  /** Paper English -> validated translation, from the report's alignment sheets. */
  pairs: Array<{ source: string; target: string }>;
}

const unescapeHtml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, "\u00a0").replace(/&amp;/g, "&");

export function htmlToLines(html: string): PaperLine[] {
  return html
    .replace(/<\/(p|h\d|li|tr|td|th)>/g, "\n")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<(strong|b)>/g, "{b}").replace(/<\/(strong|b)>/g, "{/b}")
    .replace(/<(em|i)>/g, "{i}").replace(/<\/(em|i)>/g, "{/i}")
    .replace(/<u>/g, "{u}").replace(/<\/u>/g, "{/u}")
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .map((l) => unescapeHtml(l).replace(/[ \t]+/g, " ").trim())
    .filter((l) => norm(l))
    .map((t) => ({ t }));
}

/** Body text plus headers and footers, where copyright and version lines live. */
export async function readPaperDocx(buffer: Buffer): Promise<PaperLine[]> {
  const { value } = await mammoth.convertToHtml({ buffer }, { styleMap: ["u => u"] });
  const lines = htmlToLines(value);
  const seen = new Set(lines.map((l) => norm(l.t)));
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files).filter((n) => /^word\/(header|footer)\d*\.xml$/.test(n)).sort()) {
    const xml = await zip.file(name)!.async("string");
    for (const p of xml.split(/<\/w:p>/)) {
      const t = unescapeHtml([...p.matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("")).trim();
      if (norm(t) && !seen.has(norm(t))) { seen.add(norm(t)); lines.push({ t }); }
    }
  }
  return lines;
}

export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    const o = v as { richText?: Array<{ text: string }>; text?: unknown; result?: unknown };
    if (Array.isArray(o.richText)) return o.richText.map((r) => r.text).join("");
    if (o.text !== undefined) return cellText(o.text);
    if (o.result !== undefined) return cellText(o.result);
    return "";
  }
  return String(v);
}

type Sheet = { header: string[]; rows: string[][] };

async function readSheets(buffer: Buffer): Promise<Map<string, Sheet>> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const out = new Map<string, Sheet>();
  wb.eachSheet((ws) => {
    const rows: string[][] = [];
    const width = ws.columnCount;
    // The tracked-changes column keeps which words were removed and which were added.
    const head = Array.from({ length: width }, (_, i) => cellText(ws.getRow(1).getCell(i + 1).value).trim().toLowerCase());
    const trackedCol = head.indexOf("tracked change(s)");
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      rows.push(Array.from({ length: width }, (_, i) => {
        const v = row.getCell(i + 1).value;
        return (n > 1 && i === trackedCol ? trackedFromCell(v) : null) ?? cellText(v);
      }));
    });
    out.set(ws.name.trim().toLowerCase(), { header: (rows[0] ?? []).map((h) => h.trim().toLowerCase()), rows: rows.slice(1) });
  });
  return out;
}

/** GlobalLink writes the score as 87, 87.5, "87%" or 0. */
function score(s: string): number {
  const n = Number(s.replace(/[^0-9.]/g, "") || 0);
  return Number.isFinite(n) ? Math.min(100, n) : 0;
}

export async function readXCompareReport(buffer: Buffer): Promise<ReportContent> {
  const sheets = await readSheets(buffer);
  const report = sheets.get("report");
  const col = (s: Sheet, name: string) => s.header.indexOf(name);
  if (!report || col(report, "source text") < 0 || col(report, "similarity score") < 0) {
    throw new Error('This is not a GlobalLink XCompare report: it has no "Report" sheet with Source Text and Similarity Score columns.');
  }
  const at = (s: Sheet, r: string[], name: string) => (col(s, name) >= 0 ? r[col(s, name)] ?? "" : "");
  const rows: ReportRow[] = report.rows
    .filter((r) => at(report, r, "source text").trim() || at(report, r, "source segment id").trim())
    .map((r) => ({
      id: at(report, r, "source segment id").trim(),
      source: at(report, r, "source text"),
      paper: at(report, r, "source reference text"),
      tracked: at(report, r, "tracked change(s)"),
      similarity: score(at(report, r, "similarity score")),
      note: at(report, r, "notes"),
    }));
  const pairs: ReportContent["pairs"] = [];
  for (const name of ["autoalignment", "alternative matches"]) {
    const s = sheets.get(name);
    if (!s) continue;
    const tcol = col(s, "target reference text") >= 0 ? "target reference text" : "target text";
    for (const r of s.rows) {
      const source = at(s, r, "source reference text").trim();
      const target = at(s, r, tcol).trim();
      if (source && target) pairs.push({ source, target });
    }
  }
  return { rows, pairs };
}

const stem = (f: string) =>
  f.replace(/^.*[\\/]/, "").replace(/^Master[ _]XCompare[ _]/i, "").replace(/\.(xlsx|docx|txlf)$/i, "").toLowerCase();

/** How much of two filenames' beginnings agree; used to pair a report with its file. */
export function filenameAffinity(a: string, b: string): number {
  const A = stem(a);
  const B = stem(b);
  let n = 0;
  while (n < A.length && n < B.length && A[n] === B[n]) n++;
  return n / Math.max(1, Math.min(A.length, B.length));
}

const NON_LATIN = /[\p{L}]/gu;
/** Share of letters outside the Latin alphabet, to tell a translation from the English. */
export function nonLatinShare(text: string): number {
  const letters = text.match(NON_LATIN) ?? [];
  if (letters.length === 0) return 0;
  return letters.filter((c) => !/\p{Script=Latin}/u.test(c)).length / letters.length;
}

/** Best guess for a .docx; the PM can change it on the package page. */
export function guessPaperKind(filename: string, lines: PaperLine[], sourceLang: string, targetLang: string): ReferenceKind {
  if (/instruction|guideline|readme/i.test(filename)) return "instructions";
  const targetNonLatin = /^(ar|fa|ur|he|prs|ps|ckb|yi|hi|mr|ne|bn|as|gu|pa|or|ta|te|kn|ml|si|th|lo|km|my|ka|hy|am|ti|el|ru|uk|be|bg|mk|sr|kk|ky|tg|mn|ja|ko|zh|yue)(-|$)/.test(targetLang);
  if (targetNonLatin) return nonLatinShare(lines.map((l) => l.t).join(" ")) > 0.3 ? "paper_target" : "paper_source";
  const name = filename.toLowerCase();
  const has = (code: string) => new RegExp(`(^|[^a-z])${code.toLowerCase().replace("-", "[-_]")}([^a-z]|$)`).test(name);
  if (has(targetLang)) return "paper_target";
  if (has(sourceLang)) return "paper_source";
  if (has(targetLang.split("-")[0])) return "paper_target";
  return "paper_source";
}
