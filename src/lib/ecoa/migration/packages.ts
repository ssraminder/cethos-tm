/**
 * Migration packages: create one, add its files (.txlf jobs and reference
 * documents), compare every row, and hand the finished files back.
 * Server only. Access checks belong to the callers.
 */
import JSZip from "jszip";
import { getServiceClient } from "@/lib/supabase/server";
import { readAll } from "@/lib/supabase/read-all";
import { createJobFromBuffer } from "@/lib/jobs/create";
import { exportJobAsTxlf } from "@/lib/jobs/txlf-export";
import { recordSegmentEdit, type EditActor } from "@/lib/jobs/edit-access";
import { generateJobReference } from "@/lib/jobs/reference";
import { parseTxlf } from "@/lib/xliff/txlf";
import { safeName } from "@/lib/jobs/storage-name";
import { checkTags, tagKinds } from "@/lib/jobs/tags";
import { sameTags } from "./text";
import { compareRows, findInconsistencies, type CompareRow, type ConsistencyItem } from "./compare";
import { pairReferences, type RefDoc } from "./pairing";
import { guessPaperKind, readPaperDocx, readXCompareReport, type PaperLine, type ReferenceKind, type ReportContent } from "./references";

export const BUCKET = "cat-source-files";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export interface PackageRow {
  id: string; name: string; reference: string; external_ref: string | null; client_id: string | null; project_id: string | null;
  source_lang: string; target_lang: string; instructions: string; assigned_to: string | null; deadline: string | null;
  third_party_ai_allowed: boolean; status: string; compared_at: string | null; created_by: string | null; created_at: string;
  meta: Record<string, unknown>;
}

export async function getPackage(id: string): Promise<PackageRow | null> {
  const sb = await getServiceClient();
  const { data } = await sb.from("migration_packages").select("*").eq("id", id).maybeSingle();
  return (data as PackageRow | null) ?? null;
}

export async function createPackage(input: {
  name: string; source_lang: string; target_lang: string; instructions?: string; client_id?: string | null; project_id?: string | null;
  assigned_to?: string | null; deadline?: string | null; third_party_ai_allowed?: boolean; external_ref?: string | null;
  submission_id?: string | null; created_by: string; meta?: Record<string, unknown>;
}): Promise<PackageRow> {
  if (input.source_lang === input.target_lang) throw new Error("Source and target languages must differ.");
  const sb = await getServiceClient();
  // A resubmitted form or a portal retry opens the package it already made.
  for (const key of ["submission_id", "external_ref"] as const) {
    if (!input[key]) continue;
    const { data } = await sb.from("migration_packages").select("*").eq(key, input[key]!).maybeSingle();
    if (data) return data as PackageRow;
  }
  const { data, error } = await sb.from("migration_packages").insert({
    name: input.name.trim(),
    reference: generateJobReference().replace(/^J-/, "M-"),
    source_lang: input.source_lang,
    target_lang: input.target_lang,
    instructions: input.instructions?.trim() ?? "",
    client_id: input.client_id ?? null,
    project_id: input.project_id ?? null,
    assigned_to: input.assigned_to ?? null,
    deadline: input.deadline ?? null,
    third_party_ai_allowed: input.third_party_ai_allowed ?? false,
    external_ref: input.external_ref ?? null,
    submission_id: input.submission_id ?? null,
    created_by: input.created_by,
    meta: input.meta ?? {},
  }).select("*").single();
  if (error || !data) throw new Error(`Could not create the package: ${error?.message ?? "unknown error"}`);
  return data as PackageRow;
}

/** Give every open file to one linguist, or take it back with null. */
export async function assignPackage(pkg: PackageRow, userId: string | null): Promise<void> {
  const sb = await getServiceClient();
  if (userId) {
    await sb.from("jobs").update({ assigned_to: userId, status: "assigned" }).eq("package_id", pkg.id).eq("status", "draft");
    await sb.from("jobs").update({ assigned_to: userId }).eq("package_id", pkg.id).in("status", ["assigned", "in_progress", "revision_requested"]);
  } else {
    await sb.from("jobs").update({ assigned_to: null, status: "draft" }).eq("package_id", pkg.id).in("status", ["assigned", "in_progress"]);
  }
  await sb.from("migration_packages").update({
    assigned_to: userId, updated_at: new Date().toISOString(),
    ...(["draft", "compared", "in_review"].includes(pkg.status) ? { status: userId && pkg.compared_at ? "in_review" : pkg.compared_at ? "compared" : "draft" } : {}),
  }).eq("id", pkg.id);
}

export type AddedFile =
  | { ok: true; filename: string; as: "file" | ReferenceKind; detail: string; id: string }
  | { ok: false; filename: string; error: string };

/** Storage keys allow only plain characters; the real name stays in the table. */
export { safeName };

async function addOne(pkg: PackageRow, filename: string, buffer: Buffer, actor: { id: string }): Promise<AddedFile> {
  const sb = await getServiceClient();
  const name = filename.replace(/^.*[\\/]/, "");
  const fail = (error: string): AddedFile => ({ ok: false, filename: name, error });

  if (/\.txlf$/i.test(name)) {
    const { data: dup } = await sb.from("jobs").select("id").eq("package_id", pkg.id).eq("source_filename", name).maybeSingle();
    if (dup) return fail("This file is already in the package.");
    const parsed = parseTxlf(buffer);
    if (parsed.target_lang && parsed.target_lang !== pkg.target_lang) {
      return fail(`This file is for ${parsed.target_lang}, but the package is for ${pkg.target_lang}. Make a separate package for it.`);
    }
    const job = await createJobFromBuffer({
      source_buffer: buffer, source_filename: name, source_lang: pkg.source_lang, target_lang: pkg.target_lang,
      source: pkg.external_ref ? "tms_push" : "manual", created_by: actor.id, assigned_to: pkg.assigned_to, client_id: pkg.client_id,
      deadline: pkg.deadline, third_party_ai_allowed: pkg.third_party_ai_allowed, keep_file_targets: true, meta: { package: pkg.reference },
    });
    const { error } = await sb.from("jobs").update({ package_id: pkg.id, project_id: pkg.project_id }).eq("id", job.job_id);
    if (error) return fail(error.message);
    return { ok: true, filename: name, as: "file", detail: `${job.segments} rows, ${job.words} words`, id: job.job_id };
  }

  let kind: ReferenceKind;
  let content: unknown;
  let detail: string;
  let mime: string;
  if (/\.docx$/i.test(name)) {
    const lines = await readPaperDocx(buffer);
    if (lines.length === 0) return fail("No text was found in this document.");
    kind = guessPaperKind(name, lines, pkg.source_lang, pkg.target_lang);
    content = lines;
    detail = `${lines.length} lines of text`;
    mime = DOCX_MIME;
  } else if (/\.xlsx$/i.test(name)) {
    const report = await readXCompareReport(buffer);
    kind = "xcompare_report";
    content = report;
    detail = `${report.rows.length} compared rows`;
    mime = XLSX_MIME;
  } else {
    return fail("Only .txlf files, .docx documents, .xlsx XCompare reports and .zip packages can be added.");
  }

  const { data: dupRef } = await sb.from("migration_references").select("id").eq("package_id", pkg.id).eq("filename", name).maybeSingle();
  if (dupRef) return fail("This document is already in the package.");
  const path = `migrations/${pkg.id}/references/${crypto.randomUUID()}-${safeName(name)}`;
  const { error: upErr } = await sb.storage.from(BUCKET).upload(path, buffer, { contentType: mime, upsert: false });
  if (upErr) return fail(`Could not store the file: ${upErr.message}`);
  const { data: ref, error } = await sb.from("migration_references")
    .insert({ package_id: pkg.id, kind, filename: name, storage_path: path, content, created_by: actor.id }).select("id").single();
  if (error || !ref) {
    await sb.storage.from(BUCKET).remove([path]);
    return fail(error?.message ?? "Could not save the document.");
  }
  return { ok: true, filename: name, as: kind, detail, id: ref.id };
}

const MAX_UNZIPPED = 200 * 1024 * 1024;

/** Add one uploaded file. A .zip is opened and every usable file inside is added. */
export async function addPackageFile(pkg: PackageRow, filename: string, buffer: Buffer, actor: { id: string }): Promise<AddedFile[]> {
  const run = async (name: string, buf: Buffer): Promise<AddedFile> => {
    try {
      return await addOne(pkg, name, buf, actor);
    } catch (e) {
      return { ok: false, filename: name.replace(/^.*[\\/]/, ""), error: e instanceof Error ? e.message : "Could not read this file." };
    }
  };
  if (!/\.zip$/i.test(filename)) return [await run(filename, buffer)];

  let zip: JSZip;
  try { zip = await JSZip.loadAsync(buffer); } catch { return [{ ok: false, filename, error: "This .zip could not be opened." }]; }
  const entries = Object.values(zip.files).filter((f) =>
    !f.dir && /\.(txlf|docx|xlsx)$/i.test(f.name) && !/(^|\/)(__MACOSX|~\$|\.)/.test(f.name));
  if (entries.length === 0) return [{ ok: false, filename, error: "The .zip has no .txlf, .docx or .xlsx files in it." }];
  const out: AddedFile[] = [];
  let total = 0;
  for (const e of entries) {
    const buf = await e.async("nodebuffer");
    total += buf.length;
    if (total > MAX_UNZIPPED) {
      out.push({ ok: false, filename: e.name, error: "The .zip is too large when opened. Upload the rest separately." });
      break;
    }
    out.push(await run(e.name, buf));
  }
  return out;
}

interface SegRow {
  id: string; seq: number; source_text: string; target_text: string; status: string; confirmed_by: string | null; target_origin: string | null;
}
interface PackageJob { id: string; reference: string; source_filename: string; source_storage_path: string; status: string }

export async function packageJobs(packageId: string): Promise<PackageJob[]> {
  const sb = await getServiceClient();
  const { data } = await sb.from("jobs").select("id, reference, source_filename, source_storage_path, status")
    .eq("package_id", packageId).order("source_filename");
  return (data ?? []) as PackageJob[];
}

const jobSegments = async (jobId: string): Promise<SegRow[]> => {
  const sb = await getServiceClient();
  return readAll<SegRow>((a, b) => sb.from("segments")
    .select("id, seq, source_text, target_text, status, confirmed_by, target_origin").eq("job_id", jobId).order("seq").range(a, b));
};

export async function loadReferences(packageId: string): Promise<RefDoc[]> {
  const sb = await getServiceClient();
  const { data, error } = await sb.from("migration_references").select("id, kind, filename, content, job_id").eq("package_id", packageId).order("filename");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: r.id, kind: r.kind as RefDoc["kind"], filename: r.filename, jobId: r.job_id,
    ...(r.kind === "xcompare_report" ? { report: r.content as ReportContent } : { lines: r.content as PaperLine[] }),
  }));
}

export interface PairingNames { report: string | null; paper_source: string[]; paper_target: string[] }
/** Which pile a row counts in. Validated wording that may sit on the wrong row still needs a look. */
export const bucket = (action: string, flags: string[]): "keep" | "edit" | "review" =>
  action === "keep" ? (flags.length === 0 ? "keep" : "review") : action === "edit" ? "edit" : "review";

export interface CompareSummary { files: number; rows: number; keep: number; edit: number; review: number; flagged: number }

const chunks = <T,>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/**
 * Compare every row of every file. Safe to run again after adding documents:
 * rows a person has edited or confirmed keep their text; only the
 * comparison beside them is refreshed.
 */
export async function comparePackage(packageId: string, actor: EditActor): Promise<CompareSummary> {
  const sb = await getServiceClient();
  const pkg = await getPackage(packageId);
  if (!pkg) throw new Error("Package not found.");
  const jobs = await packageJobs(packageId);
  if (jobs.length === 0) throw new Error("Add at least one .txlf file first.");
  const docs = await loadReferences(packageId);

  const old = new Map((await readAll<{ segment_id: string; prefill_text: string; note: string; drafted_at: string | null; draft_text: string | null }>((a, b) => sb
    .from("segment_migration").select("segment_id, prefill_text, note, drafted_at, draft_text").eq("package_id", packageId).order("segment_id").range(a, b)))
    .map((r) => [r.segment_id, r]));

  const summary: CompareSummary = { files: jobs.length, rows: 0, keep: 0, edit: 0, review: 0, flagged: 0 };
  for (const job of jobs) {
    const { data: file, error: dlErr } = await sb.storage.from(BUCKET).download(job.source_storage_path);
    if (dlErr || !file) throw new Error(`Could not read ${job.source_filename}: ${dlErr?.message ?? "missing"}`);
    const units = parseTxlf(Buffer.from(await file.arrayBuffer())).units;
    const segs = await jobSegments(job.id);
    if (segs.length !== units.length) throw new Error(`${job.source_filename}: the stored rows no longer match the original file.`);

    const cu = units.map((u, i) => ({ seq: i + 1, id: u.id, source: u.source_text, prefill: u.target_text ?? "", kinds: tagKinds(u.source_tags) }));
    const pair = pairReferences({ jobId: job.id, filename: job.source_filename, sources: cu.map((u) => u.source), prefills: cu.map((u) => u.prefill) }, docs);
    const rows = compareRows({
      units: cu, report: pair.report?.report,
      paperSource: pair.paperSource.flatMap((d) => d.lines ?? []), paperTarget: pair.paperTarget.flatMap((d) => d.lines ?? []),
    });

    const upserts: Record<string, unknown>[] = [];
    const changes: Array<{ seg: SegRow; target: string; status: string; origin: string | null }> = [];
    rows.forEach((r: CompareRow, i) => {
      const seg = segs[i];
      const before = old.get(seg.id);
      const prefill = cu[i].prefill;
      // Untouched = nobody confirmed it and it still says what we (or the file) put there.
      const untouched = !seg.confirmed_by && (seg.target_text === prefill || seg.target_origin === "prepared");
      const drafted = !!before?.drafted_at && seg.target_origin === "prepared" && r.action !== "keep" && r.action !== "edit";
      if (untouched && !drafted) {
        const target = r.proposed.trim();
        const changed = target !== prefill.trim();
        const status = target ? "draft" : "untranslated";
        const origin = changed ? "prepared" : null;
        if (seg.target_text !== target || seg.status !== status || seg.target_origin !== origin) changes.push({ seg, target, status, origin });
      }
      upserts.push({
        segment_id: seg.id, job_id: job.id, package_id: packageId, prefill_text: prefill, similarity: r.similarity,
        paper_source: r.paperSource, tracked_changes: r.tracked, reference_text: r.reference, case_no: r.caseNo, action: r.action,
        flags: r.flags, note: drafted ? before!.note : r.note,
        drafted_at: drafted ? before!.drafted_at : null, draft_text: drafted ? before!.draft_text : null, updated_at: new Date().toISOString(),
      });
      summary.rows += 1;
      summary[bucket(r.action, r.flags)] += 1;
      if (r.flags.length > 0) summary.flagged += 1;
    });

    for (const part of chunks(upserts, 500)) {
      const { error } = await sb.from("segment_migration").upsert(part, { onConflict: "segment_id" });
      if (error) throw new Error(`Could not save the comparison: ${error.message}`);
    }
    for (const part of chunks(changes, 20)) {
      await Promise.all(part.map(async (c) => {
        const { error } = await sb.from("segments").update({ target_text: c.target, status: c.status, target_origin: c.origin }).eq("id", c.seg.id);
        if (error) throw new Error(error.message);
        if (c.target !== c.seg.target_text) {
          await recordSegmentEdit({
            me: actor, jobId: job.id, jobStatus: job.status, segmentId: c.seg.id, seq: c.seg.seq, action: "prepare", asStaff: false,
            before: { target_text: c.seg.target_text, status: c.seg.status }, after: { target_text: c.target, status: c.status },
          });
        }
      }));
    }
    const names: PairingNames = {
      report: pair.report?.filename ?? null,
      paper_source: pair.paperSource.map((d) => d.filename), paper_target: pair.paperTarget.map((d) => d.filename),
    };
    const { data: j } = await sb.from("jobs").select("meta").eq("id", job.id).single();
    await sb.from("jobs").update({ meta: { ...((j?.meta as object) ?? {}), migration: names } }).eq("id", job.id);
  }
  await refreshConsistency(packageId);
  await sb.from("migration_packages").update({ status: pkg.status === "draft" ? "compared" : pkg.status, compared_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", packageId);
  return summary;
}

/** Look for the same English translated differently across the package's files, using today's text. */
export async function refreshConsistency(packageId: string): Promise<number> {
  const sb = await getServiceClient();
  const { data: jobs } = await sb.from("jobs").select("id, source_filename, meta").eq("package_id", packageId);
  const rows = new Map((await readAll<{ segment_id: string; action: string; case_no: number | null; consistency: string; flags: string[] }>((a, b) => sb
    .from("segment_migration").select("segment_id, action, case_no, consistency, flags").eq("package_id", packageId).order("segment_id").range(a, b)))
    .map((r) => [r.segment_id, r]));
  const items: ConsistencyItem[] = [];
  for (const j of jobs ?? []) {
    const ref = ((j.meta as { migration?: PairingNames } | null)?.migration?.paper_target ?? []).join("|");
    for (const s of await jobSegments(j.id)) {
      items.push({
        key: s.id, file: j.source_filename,
        // Questionnaire text follows its own validated document. App text has none, so it is checked across all files.
        group: rows.get(s.id)?.case_no === 3 ? "app" : ref,
        source: s.source_text, target: s.target_text,
        validated: rows.get(s.id)?.action === "keep",
      });
    }
  }
  const odd = findInconsistencies(items);
  const updates = [...rows.values()].filter((r) => (odd.get(r.segment_id) ?? "") !== r.consistency);
  for (const part of chunks(updates, 20)) {
    await Promise.all(part.map((r) => {
      const message = odd.get(r.segment_id) ?? "";
      const flags = r.flags.filter((f) => f !== "consistency").concat(message ? ["consistency"] : []);
      return sb.from("segment_migration").update({ consistency: message, flags }).eq("segment_id", r.segment_id);
    }));
  }
  return odd.size;
}

export interface FileProgress {
  id: string; reference: string; filename: string; status: string; assigned_to: string | null;
  rows: number; confirmed: number; empty: number; keep: number; edit: number; review: number; flagged: number; toDraft: number; matchingOpen: number;
  /** Rows whose formatting tags differ from the English. */
  tagRows: number[];
  pairing: PairingNames | null;
}

export async function packageProgress(packageId: string): Promise<FileProgress[]> {
  const sb = await getServiceClient();
  const { data: jobs } = await sb.from("jobs").select("id, reference, source_filename, status, assigned_to, meta").eq("package_id", packageId).order("source_filename");
  const ids = (jobs ?? []).map((j) => j.id);
  if (ids.length === 0) return [];
  const segs = await readAll<{ id: string; job_id: string; seq: number; source_text: string; status: string; target_text: string; target_origin: string | null; confirmed_by: string | null; meta: { tags?: unknown } | null }>((a, b) => sb
    .from("segments").select("id, job_id, seq, source_text, status, target_text, target_origin, confirmed_by, meta").in("job_id", ids).order("id").range(a, b));
  const mig = new Map((await readAll<MigrationRow>((a, b) => sb
    .from("segment_migration").select("segment_id, action, flags, drafted_at, prefill_text").eq("package_id", packageId).order("segment_id").range(a, b))).map((r) => [r.segment_id, r]));
  return (jobs ?? []).map((j) => {
    const p: FileProgress = {
      id: j.id, reference: j.reference, filename: j.source_filename, status: j.status, assigned_to: j.assigned_to,
      rows: 0, confirmed: 0, empty: 0, keep: 0, edit: 0, review: 0, flagged: 0, toDraft: 0, matchingOpen: 0, tagRows: [],
      pairing: (j.meta as { migration?: PairingNames } | null)?.migration ?? null,
    };
    for (const s of segs) {
      if (s.job_id !== j.id) continue;
      p.rows += 1;
      if (s.status === "translated" || s.status === "reviewed") p.confirmed += 1;
      if (!s.target_text.trim()) p.empty += 1;
      else if (checkTags(s.source_text, s.target_text, tagKinds(s.meta?.tags))?.severity === "critical") p.tagRows.push(s.seq);
      const m = mig.get(s.id);
      if (!m) continue;
      p[bucket(m.action, m.flags)] += 1;
      if (m.flags.length > 0) p.flagged += 1;
      if (needsDraft(m, s)) p.toDraft += 1;
      if (m.action === "keep" && m.flags.length === 0 && s.status === "draft" && !s.target_origin) p.matchingOpen += 1;
    }
    p.tagRows.sort((a, b) => a - b);
    return p;
  });
}

export interface MigrationRow { segment_id: string; action: string; flags: string[]; drafted_at: string | null; prefill_text: string }

/** Rows a prepared draft would help: not settled by the validated text, and nobody has worked on them yet. */
export function needsDraft(m: MigrationRow, s: { target_text: string; target_origin: string | null; confirmed_by: string | null }): boolean {
  if (m.action !== "review" || m.drafted_at || s.confirmed_by) return false;
  return s.target_text.trim() === m.prefill_text.trim();
}

/** All the package's .txlf files with the translations written in, in one .zip. */
export async function exportPackageZip(packageId: string): Promise<{ buffer: Buffer; files: number; tagProblems: string[] }> {
  const zip = new JSZip();
  const tagProblems: string[] = [];
  const jobs = await packageJobs(packageId);
  for (const j of jobs) {
    const res = await exportJobAsTxlf(j.id);
    if ("error" in res) throw new Error(`${j.source_filename}: ${res.error}`);
    if (res.unresolvedTags.length > 0) tagProblems.push(`${j.source_filename}: rows ${res.unresolvedTags.join(", ")}`);
    zip.file(res.filename, res.buffer);
  }
  return { buffer: await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }), files: jobs.length, tagProblems };
}
