/**
 * QA for a whole migration package: the rule checks run on every file, and
 * the open findings travel to the linguist in the review workbook.
 */
import { getServiceClient } from "@/lib/supabase/server";
import { readAll } from "@/lib/supabase/read-all";
import { runQaForJob } from "@/lib/qa/run";

export interface OpenFinding { id: string; segment_id: string; rule: string; severity: string; message: string; suggested_target: string | null }
export interface QaCounts { open: number; mustFix: number }

export const SEVERITY_LABELS: Record<string, string> = { critical: "Must fix", major: "Important", minor: "Minor" };
const RANK: Record<string, number> = { critical: 0, major: 1, minor: 2 };

/** The rule messages speak of source and target; a linguist reads English and translation. */
export const plainMessage = (m: string) => m
  .replace(/\bSource\b/g, "English").replace(/\bthe source\b/g, "the English").replace(/\bsource\b/g, "English")
  .replace(/\bTarget\b/g, "Translation").replace(/\btarget\b/g, "translation");

const chunks = <T,>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

async function segmentIds(jobIds: string[]): Promise<string[]> {
  if (jobIds.length === 0) return [];
  const sb = await getServiceClient();
  return (await readAll<{ id: string }>((a, b) => sb.from("segments").select("id").in("job_id", jobIds).order("id").range(a, b))).map((s) => s.id);
}

/** Findings nobody has settled yet, the most serious first. */
export async function openFindings(jobIds: string[]): Promise<OpenFinding[]> {
  const ids = await segmentIds(jobIds);
  const sb = await getServiceClient();
  const out: OpenFinding[] = [];
  for (const part of chunks(ids, 150)) {
    const { data, error } = await sb.from("qa_findings").select("id, segment_id, rule, severity, message, suggested_target")
      .in("segment_id", part).is("resolved_at", null).eq("ignored", false).order("id");
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as OpenFinding[]));
  }
  return out.sort((a, b) => (RANK[a.severity] ?? 3) - (RANK[b.severity] ?? 3));
}

export const countFindings = (f: Array<{ severity: string }>): QaCounts => ({ open: f.length, mustFix: f.filter((x) => x.severity === "critical").length });

/**
 * A finding somebody answered "not an error" stays answered: a new run would
 * raise it again for the same row, so the repeat is removed. Must-fix
 * findings are never dropped this way.
 */
async function dropAnswered(jobId: string): Promise<void> {
  const ids = await segmentIds([jobId]);
  const sb = await getServiceClient();
  for (const part of chunks(ids, 150)) {
    const { data: answered } = await sb.from("qa_findings").select("segment_id, rule, message")
      .in("segment_id", part).eq("reviewer_action", "reject").not("resolved_at", "is", null);
    if (!answered?.length) continue;
    const key = (f: { segment_id: string; rule: string; message: string }) => `${f.segment_id}|${f.rule}|${f.message}`;
    const known = new Set(answered.map(key));
    const { data: fresh } = await sb.from("qa_findings").select("id, segment_id, rule, message, severity")
      .in("segment_id", part).is("resolved_at", null).eq("ignored", false);
    const repeat = (fresh ?? []).filter((f) => f.severity !== "critical" && known.has(key(f))).map((f) => f.id as string);
    for (const del of chunks(repeat, 150)) await sb.from("qa_findings").delete().in("id", del);
  }
}

/** Run the rule checks on every file the caller may see. Files that are closed are left alone. */
export async function runPackageQa(jobIds: string[], actorId: string): Promise<QaCounts & { files: number; skipped: string[] }> {
  const sb = await getServiceClient();
  const { data: jobs } = jobIds.length ? await sb.from("jobs").select("id, source_filename, status").in("id", jobIds).order("source_filename") : { data: [] };
  const skipped: string[] = [];
  const done: string[] = [];
  for (const j of jobs ?? []) {
    if (["closed", "cancelled", "qa_running"].includes(j.status)) { skipped.push(`${j.source_filename}: the file is ${String(j.status).replace(/_/g, " ")}.`); continue; }
    try {
      await runQaForJob(j.id, actorId);
      await dropAnswered(j.id);
      done.push(j.id);
    } catch (e) {
      skipped.push(`${j.source_filename}: ${e instanceof Error ? e.message : "the check failed"}`);
    }
  }
  return { ...countFindings(await openFindings(done)), files: done.length, skipped };
}
