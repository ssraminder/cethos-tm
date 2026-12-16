/**
 * The linguist's side of a migration package: who may open it, row comments,
 * confirming the rows that already match, and delivering the files.
 */
import { getServiceClient } from "@/lib/supabase/server";
import { readAll } from "@/lib/supabase/read-all";
import { isStaffRole, jobEditAccess, type EditActor } from "@/lib/jobs/edit-access";
import { finalizeDelivery } from "@/lib/qa/deliver";
import { sameTags } from "./text";
import { bucket, getPackage, type PackageRow } from "./packages";

/** Wording shown to linguists and in the Excel file. */
export const FLAG_LABELS: Record<string, string> = {
  needs_translation: "Needs a translation",
  source_changed: "English changed",
  new_text: "New electronic text",
  not_in_reference: "Not in validated document",
  check_row: "Check it is the right row",
  tags: "Check tags",
  consistency: "Translated differently elsewhere",
  query: "Question for PM",
};
export const ACTION_LABELS: Record<string, string> = {
  keep: "Matches reference",
  edit: "Changed from file",
  review: "Check",
};

export const rowLabel = (action: string, flags: string[]) => ACTION_LABELS[bucket(action, flags)];

export interface PackageAccess { pkg: PackageRow; staff: boolean; jobIds: string[] }

/** Staff see every file; a linguist sees the files assigned to them. Null = not allowed. */
export async function packageAccess(packageId: string, me: EditActor): Promise<PackageAccess | null> {
  if (!/^[0-9a-f-]{36}$/i.test(packageId)) return null;
  const pkg = await getPackage(packageId);
  if (!pkg) return null;
  const sb = await getServiceClient();
  const staff = isStaffRole(me.role);
  const { data } = await sb.from("jobs").select("id, assigned_to, reviewer_id").eq("package_id", packageId);
  const jobIds = (data ?? []).filter((j) => staff || j.assigned_to === me.id || j.reviewer_id === me.id).map((j) => j.id as string);
  return staff || jobIds.length > 0 ? { pkg, staff, jobIds } : null;
}

export interface RowComment { id: string; body: string; author: string; mine: boolean; resolved: boolean; at: string }

export async function commentsForJobs(jobIds: string[], meId: string): Promise<Map<string, RowComment[]>> {
  const out = new Map<string, RowComment[]>();
  if (jobIds.length === 0) return out;
  const sb = await getServiceClient();
  const rows = await readAll<{ id: string; segment_id: string; body: string; author_id: string | null; resolved_at: string | null; created_at: string }>((a, b) => sb
    .from("segment_comments").select("id, segment_id, body, author_id, resolved_at, created_at, segments!inner(job_id)")
    .in("segments.job_id", jobIds).order("created_at").order("id").range(a, b));
  const authors = [...new Set(rows.map((r) => r.author_id).filter((x): x is string => !!x))];
  const { data: people } = authors.length ? await sb.from("profiles").select("id, full_name, email").in("id", authors) : { data: [] };
  const name = new Map((people ?? []).map((p) => [p.id as string, (p.full_name || p.email) as string]));
  for (const r of rows) {
    out.set(r.segment_id, [...(out.get(r.segment_id) ?? []), {
      id: r.id, body: r.body, author: r.author_id ? name.get(r.author_id) ?? "Unknown" : "Unknown",
      mine: r.author_id === meId, resolved: !!r.resolved_at, at: r.created_at,
    }]);
  }
  return out;
}

async function segmentJob(segmentId: string) {
  const sb = await getServiceClient();
  const { data } = await sb.from("segments").select("id, job_id, jobs!inner(assigned_to, reviewer_id, status)").eq("id", segmentId).maybeSingle();
  return data as unknown as { id: string; job_id: string; jobs: { assigned_to: string | null; reviewer_id: string | null; status: string } } | null;
}
const maySee = (me: EditActor, j: { assigned_to: string | null; reviewer_id: string | null }) =>
  isStaffRole(me.role) || j.assigned_to === me.id || j.reviewer_id === me.id;

export async function addComment(me: EditActor, segmentId: string, body: string): Promise<{ ok: true; jobId: string } | { ok: false; error: string }> {
  const text = body.trim();
  if (!text) return { ok: false, error: "Write a comment first." };
  if (text.length > 4000) return { ok: false, error: "The comment is too long." };
  const seg = await segmentJob(segmentId);
  if (!seg || !maySee(me, seg.jobs)) return { ok: false, error: "Row not found" };
  const sb = await getServiceClient();
  const { error } = await sb.from("segment_comments").insert({ segment_id: segmentId, author_id: me.id, body: text });
  return error ? { ok: false, error: error.message } : { ok: true, jobId: seg.job_id };
}

export async function resolveComment(me: EditActor, commentId: string, resolved: boolean): Promise<{ ok: true; jobId: string } | { ok: false; error: string }> {
  const sb = await getServiceClient();
  const { data: c } = await sb.from("segment_comments").select("id, segment_id").eq("id", commentId).maybeSingle();
  const seg = c ? await segmentJob(c.segment_id) : null;
  if (!c || !seg || !maySee(me, seg.jobs)) return { ok: false, error: "Comment not found" };
  const { error } = await sb.from("segment_comments").update({ resolved_at: resolved ? new Date().toISOString() : null }).eq("id", commentId);
  return error ? { ok: false, error: error.message } : { ok: true, jobId: seg.job_id };
}

const chunks = <T,>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/**
 * Confirm, in one go, the rows whose text is still exactly the validated
 * translation. Anything edited, flagged or not found stays for a person.
 */
export async function confirmMatchingRows(me: EditActor, jobIds: string[]): Promise<{ confirmed: number; skippedFiles: number }> {
  const sb = await getServiceClient();
  let confirmed = 0;
  let skippedFiles = 0;
  for (const jobId of jobIds) {
    const { data: job } = await sb.from("jobs").select("id, assigned_to, status, source_lang, target_lang").eq("id", jobId).maybeSingle();
    if (!job) continue;
    const access = jobEditAccess(me, job);
    if (!access.ok) { skippedFiles += 1; continue; }
    const keep = new Set((await readAll<{ segment_id: string; flags: string[] }>((a, b) => sb.from("segment_migration")
      .select("segment_id, flags").eq("job_id", jobId).eq("action", "keep").order("segment_id").range(a, b)))
      .filter((m) => m.flags.length === 0).map((m) => m.segment_id));
    const rows = (await readAll<{ id: string; seq: number; source_text: string; target_text: string; target_origin: string | null }>((a, b) => sb.from("segments")
      .select("id, seq, source_text, target_text, target_origin").eq("job_id", jobId).eq("status", "draft").order("seq").range(a, b)))
      // No origin = the text is as the file brought it.
      .filter((s) => keep.has(s.id) && !s.target_origin && s.target_text.trim() && sameTags(s.source_text, s.target_text));
    if (rows.length === 0) continue;
    const now = new Date().toISOString();
    const { data: tms } = await sb.from("job_resources").select("resource_id").eq("job_id", jobId).eq("resource_type", "tm");
    for (const part of chunks(rows, 200)) {
      const { data: done, error } = await sb.from("segments").update({ status: "translated", confirmed_by: me.id, confirmed_at: now })
        .in("id", part.map((r) => r.id)).eq("status", "draft").select("id");
      if (error) throw new Error(error.message);
      const ok = new Set((done ?? []).map((d) => d.id));
      const saved = part.filter((r) => ok.has(r.id));
      confirmed += saved.length;
      const { error: histErr } = await sb.from("segment_edits").insert(saved.map((r) => ({
        segment_id: r.id, job_id: jobId, seq: r.seq, actor_id: me.id, actor_email: me.email ?? null, actor_role: me.role,
        as_staff: access.asStaff, action: "confirm", job_status: job.status,
        before: { target_text: r.target_text, status: "draft" }, after: { target_text: r.target_text, status: "translated" },
      })));
      if (histErr) console.error("[migration] history insert failed", histErr.message);
      for (const tm of tms ?? []) {
        const { error: tmErr } = await sb.from("tm_units").upsert(saved.map((r) => ({
          tm_id: tm.resource_id, source_text: r.source_text, target_text: r.target_text,
          meta: { job_id: jobId, segment_id: r.id, source_lang: job.source_lang, target_lang: job.target_lang, confirmed_by: me.id, confirmed_at: now },
        })), { onConflict: "tm_id,source_hash,target_text", ignoreDuplicates: true });
        if (tmErr) console.error("[migration] TM insert failed", tmErr.message);
      }
    }
    if (job.status === "assigned" && !access.asStaff) await sb.from("jobs").update({ status: "in_progress" }).eq("id", jobId);
  }
  return { confirmed, skippedFiles };
}

/** Deliver every file that is ready. Files with open rows are listed, not delivered. */
export async function deliverPackageFiles(me: EditActor, jobIds: string[]): Promise<{ delivered: number; problems: string[] }> {
  const sb = await getServiceClient();
  const { data: jobs } = await sb.from("jobs").select("id, source_filename, status").in("id", jobIds).order("source_filename");
  let delivered = 0;
  const problems: string[] = [];
  for (const j of jobs ?? []) {
    if (["delivered", "approved", "closed", "cancelled", "pm_review"].includes(j.status)) continue;
    const res = await finalizeDelivery(j.id, me.id);
    if (res.ok) delivered += 1;
    else problems.push(`${j.source_filename}: ${res.error}`);
  }
  return { delivered, problems };
}
