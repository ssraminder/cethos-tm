/**
 * Which reference documents belong to which .txlf. One package holds several
 * questionnaires, and the same English can have a different validated
 * translation in each, so a file is only checked against its own documents.
 */
import { coverage } from "./compare";
import { filenameAffinity, type PaperLine, type ReportContent } from "./references";
import { norm } from "./text";

export interface RefDoc {
  id: string;
  kind: "paper_source" | "paper_target" | "xcompare_report" | "instructions";
  filename: string;
  /** Set by the PM: use this document for this one file only. */
  jobId: string | null;
  lines?: PaperLine[];
  report?: ReportContent;
}
export interface FileTexts { jobId: string; filename: string; sources: string[]; prefills: string[] }
export interface Pairing { report: RefDoc | null; paperSource: RefDoc[]; paperTarget: RefDoc[] }

const MIN_COVERAGE = 0.15;

function pickPaper(docs: RefDoc[], jobId: string, texts: string[]): RefDoc[] {
  const forced = docs.filter((d) => d.jobId === jobId);
  if (forced.length > 0) return forced;
  const open = docs.filter((d) => !d.jobId);
  const scored = open.map((d) => ({ d, s: coverage(texts, d.lines ?? []) })).sort((a, b) => b.s - a.s);
  return scored.length > 0 && scored[0].s >= MIN_COVERAGE ? [scored[0].d] : [];
}

/** Instrument-like codes in a filename: letters joined to digits or dashes, e.g. ABC-12, WBD. */
const codes = (f: string) => new Set((f.toUpperCase().match(/[A-Z]{3,}(?:-?[A-Z0-9]{2,})*/g) ?? []).flatMap((c) => c.split("-")).filter((c) => c.length >= 3));
function sharedCodes(a: string, b: string): number {
  const A = codes(a);
  return [...codes(b)].filter((c) => A.has(c)).length;
}

export function pairReferences(file: FileTexts, docs: RefDoc[]): Pairing {
  const reports = docs.filter((d) => d.kind === "xcompare_report" && d.report && (!d.jobId || d.jobId === file.jobId));
  const want = file.sources.map(norm);
  const scored = reports.map((d) => {
    const have = new Set(d.report!.rows.map((r) => norm(r.source)));
    const hit = want.length ? want.filter((t) => have.has(t)).length / want.length : 0;
    return { d, hit, same: d.report!.rows.length === want.length ? 1 : 0, name: filenameAffinity(d.filename, file.filename) };
  }).filter((x) => x.hit >= 0.5 || x.d.jobId === file.jobId)
    .sort((a, b) => Number(b.d.jobId === file.jobId) - Number(a.d.jobId === file.jobId) || b.name - a.name || b.same - a.same || b.hit - a.hit);
  const report = scored[0]?.d ?? null;

  // What the paper English says, per the report, finds the document better than the electronic text.
  const paperTexts = report ? report.report!.rows.map((r) => r.paper).filter((t) => norm(t)) : file.sources;
  const paperSource = pickPaper(docs.filter((d) => d.kind === "paper_source"), file.jobId, paperTexts.length ? paperTexts : file.sources);

  const targets = docs.filter((d) => d.kind === "paper_target");
  let paperTarget = pickPaper(targets, file.jobId, file.prefills);
  if (paperTarget.length === 0) {
    // No usable translation in the file yet: go by name, against the file and its English document.
    const names = [file.filename, ...paperSource.map((d) => d.filename)];
    const best = targets.filter((d) => !d.jobId)
      .map((d) => ({ d, s: Math.max(...names.map((n) => sharedCodes(n, d.filename))) }))
      .sort((a, b) => b.s - a.s);
    if (best.length === 1 && docs.filter((d) => d.kind === "paper_source").length <= 1) paperTarget = [best[0].d];
    else if (best[0] && best[0].s > 0 && best[0].s > (best[1]?.s ?? 0)) paperTarget = [best[0].d];
  }
  return { report, paperSource, paperTarget };
}
