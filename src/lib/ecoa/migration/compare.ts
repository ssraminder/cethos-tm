/**
 * The migration check, row by row: how close the electronic English is to the
 * paper English, whether the translation that came with the file is word for
 * word the validated one, and what is left for a person to do.
 *
 * Rules (PD migration instructions, XC 2.0):
 *  - copy the validated translation word for word;
 *  - adapt it only where the electronic English changed;
 *  - translate text that is new in the electronic version;
 *  - layout tags follow the new source;
 *  - errors in the reference or the source are flagged, never fixed.
 *
 * Pure: no database, no files, no outside services.
 */
import { diffTracked, wordsOnly } from "./tracked";
import { checkTags, placeTags, type TagKinds } from "@/lib/jobs/tags";
import { bag, bagScore, norm, placeholders, plain, sentences, similarity } from "./text";
import type { PaperLine, ReportContent } from "./references";

export type MigrationAction = "keep" | "review" | "edit";
export type MigrationFlag =
  | "needs_translation" // nothing there yet
  | "source_changed"    // electronic English differs from paper
  | "new_text"          // not in the paper version
  | "not_in_reference"  // translation that came with the file is not the validated one
  | "check_row"         // validated wording, but maybe another row's
  | "tags"              // tag problem
  | "consistency"       // same English, different translation elsewhere
  | "query";            // a question for the PM

export interface CompareUnit {
  seq: number;
  id: string;
  source: string;
  prefill: string;
  /** Which tags open, close or stand alone. */
  kinds?: TagKinds;
}
export interface CompareInput {
  units: CompareUnit[];
  report?: ReportContent | null;
  paperSource: PaperLine[];
  paperTarget: PaperLine[];
}
export interface CompareRow {
  seq: number;
  similarity: number | null;
  paperSource: string;
  tracked: string;
  /** Validated translation for this row, plain text; empty when not found. */
  reference: string;
  caseNo: 1 | 2 | 3;
  action: MigrationAction;
  flags: MigrationFlag[];
  note: string;
  /** What the target should start as. Equal to the prefill unless a rule changed it. */
  proposed: string;
}

/** Buttons and system messages the eCOA app adds; never in a paper questionnaire. */
const APP_TEXT = new Set([
  "Back", "Next", "Begin", "Submit", "Finish", "Cancel", "Yes", "No", "OK", "Value is required", "No answer provided",
  "No image provided", "Thank you for your response.", "Please review your answers below.", "Select one response.",
  "You may turn in your responses once you are done reviewing.",
]);
const isAppText = (s: string) => APP_TEXT.has(s) || /^Page \d+( of \d+)?$/.test(s);

/** Below this the best paper line is a different sentence, not an earlier version of this one. */
const SAME_SENTENCE = 45;

interface Candidate { text: string; n: string; bag: Map<string, number>; line: number; target: string }

/** Paper lines, and the sentences inside long ones, each with its translation when the two documents line up. */
function candidates(src: PaperLine[], tgt: PaperLine[], pairs: ReportContent["pairs"]): Candidate[] {
  const aligned = src.length > 0 && src.length === tgt.length;
  const out: Candidate[] = [];
  const add = (text: string, line: number, target: string) => {
    const n = norm(text);
    if (n) out.push({ text: n, n, bag: bag(n), line, target: plain(target) });
  };
  for (const p of pairs) add(p.source, -1, p.target);
  src.forEach((l, i) => {
    const t = aligned ? tgt[i].t : "";
    add(l.t, i, t);
    const ss = sentences(norm(l.t));
    if (ss.length > 1) {
      const ts = t ? sentences(plain(t)) : [];
      ss.forEach((s, k) => add(s, i, ts.length === ss.length ? ts[k] : ""));
    }
  });
  return out;
}

/** Best paper line; between equal matches, the next one in reading order. */
function bestCandidate(source: string, cands: Candidate[], after: number): { c: Candidate; score: number } | null {
  const n = norm(source);
  const b = bag(n);
  let best: { c: Candidate; score: number } | null = null;
  for (const c of cands) {
    if (c.n !== n && best && bagScore(b, c.bag) < best.score) continue;
    const score = similarity(n, c.n);
    if (score === 0) continue;
    const better = !best || score > best.score ||
      (score === best.score && ((!best.c.target && !!c.target) || (best.c.line < after && c.line >= after && (!!c.target || !best.c.target))));
    if (better) best = { c, score };
  }
  return best;
}

/** Put the source's tags around a tagless target, when they simply wrap the whole text. */
export function wrapTags(source: string, target: string): string | null {
  if (placeholders(target).length > 0) return null;
  const m = source.match(/^((?:\s*\{\d+\})*)\s*([^{}]*?)\s*((?:\{\d+\}\s*)*)$/);
  return m ? `${m[1].trim()}${target}${m[3].trim()}` : null;
}

const MARK = /\{(b|u|i)\}([\s\S]*?)\{\/\1\}/g;
/** Place one inner tag pair where the validated document marks its bold/italic/underlined words. */
function placeByMarks(source: string, target: string, lines: PaperLine[]): string | null {
  const m = source.match(/^([^{}]*)((?:\{\d+\})+)([^{}]+)((?:\{\d+\})+)([^{}]*)$/);
  if (!m || placeholders(target).length > 0) return null;
  const want = plain(target);
  for (const l of lines) {
    if (!l.t.includes("{")) continue;
    if (!norm(l.t).includes(norm(want))) continue;
    const spans = [...l.t.matchAll(MARK)].map((x) => plain(x[2])).filter((s) => s && want.includes(s));
    if (spans.length !== 1) return null;
    const at = want.indexOf(spans[0]);
    if (want.indexOf(spans[0], at + 1) >= 0) return null;
    return want.slice(0, at) + m[2] + spans[0] + m[4] + want.slice(at + spans[0].length);
  }
  return null;
}

const tagsFor = (source: string, target: string, lines: PaperLine[]): string | null => {
  if (placeholders(source).length === 0) return plain(target);
  return wrapTags(source, plain(target)) ?? placeByMarks(source, target, lines);
};

/** Find each unit's line in the XCompare report: by position when the report lists this file, else by its English. */
function reportRows(units: CompareUnit[], report: ReportContent | null | undefined) {
  const out = new Map<number, ReportContent["rows"][number]>();
  if (!report) return out;
  const { rows } = report;
  const byPosition = rows.length === units.length &&
    units.filter((u, i) => norm(u.source) === norm(rows[i].source)).length >= units.length * 0.8;
  if (byPosition) {
    units.forEach((u, i) => out.set(u.seq, rows[i]));
    return out;
  }
  const byText = new Map<string, ReportContent["rows"]>();
  for (const r of rows) byText.set(norm(r.source), [...(byText.get(norm(r.source)) ?? []), r]);
  for (const u of units) {
    const list = byText.get(norm(u.source));
    if (list?.length) out.set(u.seq, list.length > 1 ? list.shift()! : list[0]);
  }
  return out;
}

export function compareRows(input: CompareInput): CompareRow[] {
  const { units, report, paperSource, paperTarget } = input;
  const reports = reportRows(units, report);
  const cands = candidates(paperSource, paperTarget, report?.pairs ?? []);
  const canCompare = !!report || paperSource.length > 0;
  const haveReference = paperTarget.length > 0 || cands.some((c) => c.target);
  const refLines = paperTarget.map((l) => ({ raw: plain(l.t), n: norm(l.t) }));
  const refText = refLines.map((r) => r.n).join("\n");
  const pairTargets = new Set(cands.map((c) => norm(c.target)).filter(Boolean));
  let cursor = 0;

  // One translation under two different English texts: at most one of them can be right.
  const usedFor = new Map<string, Set<string>>();
  for (const u of units) {
    const t = norm(u.prefill);
    if (t) usedFor.set(t, (usedFor.get(t) ?? new Set()).add(norm(u.source)));
  }

  return units.map((u) => {
    const src = norm(u.source);
    const pre = norm(u.prefill);
    const rep = reports.get(u.seq);
    const best = cands.length > 0 ? bestCandidate(rep?.paper || u.source, cands, cursor) : null;
    const usable = best && best.score >= SAME_SENTENCE ? best : null;
    if (usable && usable.c.line >= 0 && usable.score === 100) cursor = usable.c.line;

    const sim = rep ? rep.similarity : canCompare ? (usable ? similarity(u.source, usable.c.text) : 0) : null;
    const paper = rep ? rep.paper : usable?.c.text ?? "";

    // The validated translation for this row.
    const inRef = pre.length > 0 && (refText.includes(pre) || pairTargets.has(pre));
    let reference = "";
    let exactRef = false; // the reference text is this row's translation and nothing more
    if (usable?.c.target && (sim ?? 0) > 0) {
      reference = usable.c.target;
      exactRef = sim === 100 && (best!.score === 100);
    } else if (inRef) {
      const hit = refLines.filter((r) => r.n.includes(pre)).sort((a, b) => a.n.length - b.n.length)[0];
      reference = hit?.raw ?? plain(u.prefill);
    } else if (pre && (sim ?? 0) > 0) {
      const near = refLines.map((r) => ({ r, s: similarity(pre, r.n) })).sort((a, b) => b.s - a.s)[0];
      if (near && near.s >= 50) reference = near.r.raw;
    }

    const flags = new Set<MigrationFlag>();
    const notes: string[] = [];
    let action: MigrationAction = "review";
    let proposed = u.prefill;
    const caseNo: 1 | 2 | 3 = sim === null ? 1 : sim === 0 ? 3 : sim < 100 ? 2 : 1;

    if (isAppText(src) && (sim === null || sim === 0)) {
      flags.add("new_text");
      notes.push(pre ? "App text, not in the paper version. The text that came with the file is kept; please check it." : "App text, not in the paper version. Needs a translation.");
    } else if (sim === null) {
      notes.push("Not compared: add the paper documents or the XCompare report to this package.");
    } else if (caseNo === 3) {
      flags.add("new_text");
      notes.push("New electronic text, not in the paper version. Needs a linguist's confirmation.");
    } else if (caseNo === 2) {
      flags.add("source_changed");
      notes.push("The electronic English differs from the paper English. Adapt the validated translation only where the English changed.");
    } else if (inRef && (!exactRef || norm(reference).includes(pre))) {
      action = "keep";
      if (exactRef) {
        notes.push("Matches the validated translation exactly.");
      } else {
        // The wording is validated, but which English sentence it belongs to is not proven.
        flags.add("check_row");
        notes.push("This wording is in the validated document. Check that it belongs to this English sentence.");
      }
    } else if (exactRef) {
      const withTags = tagsFor(u.source, reference, paperTarget);
      if (withTags !== null) {
        proposed = withTags;
        action = "edit";
        notes.push(pre
          ? "The text that came with the file differed from the validated translation; replaced with the validated wording."
          : "Validated translation copied word for word.");
      } else {
        flags.add("tags");
        if (pre) flags.add("not_in_reference");
        notes.push("The validated translation is known, but the formatting tags have to be placed by hand.");
      }
    } else {
      flags.add("not_in_reference");
      notes.push(haveReference
        ? "The English matches the paper version, but this translation was not found in the validated document."
        : "The English matches the paper version. There is no validated translation in this package to check against.");
    }

    if (action === "keep" && !exactRef && (usedFor.get(pre)?.size ?? 0) > 1) {
      action = "review";
      notes.push("The same translation is also used for different English in this file, so one of the rows is probably wrong.");
    }

    // Formatting tags the file's own translation had dropped or changed.
    if (proposed.trim() && checkTags(u.source, proposed, u.kinds)) {
      const byRule = placeTags(u.source, proposed, u.kinds);
      const fixed = byRule.sure ? byRule.text : placeholders(proposed).length === 0 ? tagsFor(u.source, proposed, paperTarget) : null;
      if (fixed !== null) {
        proposed = fixed;
        // A row that needs a decision still needs it; only its tags are repaired.
        if (action === "keep") action = "edit";
        notes.push("Tags only: the formatting tags were missing or out of place and have been put right; the words are unchanged.");
      } else {
        flags.add("tags");
        if (action === "keep") action = "review";
        notes.push("The formatting tags do not match the source; place them by hand.");
      }
    }
    if (!proposed.trim()) flags.add("needs_translation");
    if (rep?.note.trim()) notes.push(`XCompare note: ${rep.note.trim()}`);

    return {
      seq: u.seq, similarity: sim, paperSource: paper, tracked: rep?.tracked.trim() ? wordsOnly(rep.tracked) : sim !== null && sim > 0 && sim < 100 ? diffTracked(paper, u.source) : "", reference, caseNo, action,
      flags: [...flags], note: notes.join(" "), proposed,
    };
  });
}

/** How well a paper document fits a file: share of the file's longer sentences it contains. */
export function coverage(texts: string[], lines: PaperLine[]): number {
  const long = texts.map(norm).filter((t) => t.split(" ").length >= 3 && !isAppText(t));
  if (long.length === 0 || lines.length === 0) return 0;
  const hay = lines.map((l) => norm(l.t)).join("\n").toLowerCase();
  return long.filter((t) => hay.includes(t.toLowerCase())).length / long.length;
}

export interface ConsistencyItem { key: string; file: string; group: string; source: string; target: string; validated: boolean }

/**
 * Same English, different translation, within files that share a reference.
 * Returns a message per odd row. Validated wording is never asked to change:
 * the rows that differ from it are.
 */
export function findInconsistencies(items: ConsistencyItem[]): Map<string, string> {
  const groups = new Map<string, ConsistencyItem[]>();
  for (const it of items) {
    if (!norm(it.target)) continue;
    const k = `${it.group}\u0000${norm(it.source)}`;
    groups.set(k, [...(groups.get(k) ?? []), it]);
  }
  const out = new Map<string, string>();
  for (const list of groups.values()) {
    const counts = new Map<string, number>();
    for (const it of list) counts.set(norm(it.target), (counts.get(norm(it.target)) ?? 0) + (it.validated ? 1000 : 1));
    if (counts.size < 2) continue;
    const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const n = list.filter((it) => norm(it.target) === top).length;
    for (const it of list) {
      if (it.validated || norm(it.target) === top) continue;
      const where = list.find((x) => norm(x.target) === top)!.file;
      out.set(it.key, `The same English is translated as "${top}" in ${n} other row${n === 1 ? "" : "s"} (for example in ${where}).`);
    }
  }
  return out;
}
