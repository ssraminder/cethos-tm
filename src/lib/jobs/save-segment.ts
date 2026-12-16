/**
 * Save (and optionally confirm) one segment's translation. Shared by the
 * editor and the Excel import so both follow the same rules: who may edit,
 * history, job stage, and the translation memory on confirm.
 */
import { getServiceClient } from "@/lib/supabase/server";
import { upsertTmUnit } from "@/lib/tm/default-tm";
import { checkTags, hasTags, placeTags, tagKinds } from "@/lib/jobs/tags";
import { jobEditAccess, recordSegmentEdit, type EditActor } from "@/lib/jobs/edit-access";

export const TARGET_ORIGINS = ["human", "mt", "mt_edited", "tm", "tm_edited", "copied_source", "prepared", "prepared_edited"] as const;
export type TargetOrigin = (typeof TARGET_ORIGINS)[number];

export type SaveSegmentResult = { ok: true; jobId: string; status: string; target: string } | { ok: false; error: string };

/**
 * Confirmed pairs go into every TM attached to the job. Each TM row carries
 * where it came from, so confirming the same segment again with a new
 * translation replaces its earlier row instead of adding another.
 */
export async function writeToTms(a: {
  jobId: string; segmentId: string; source: string; target: string; sourceLang: string; targetLang: string; userId: string;
}): Promise<void> {
  const supabase = await getServiceClient();
  const { data: tms } = await supabase.from("job_resources").select("resource_id").eq("job_id", a.jobId).eq("resource_type", "tm");
  await Promise.all((tms ?? []).map((r) => upsertTmUnit({
    tm_id: r.resource_id,
    source_text: a.source,
    target_text: a.target,
    provenance: {
      job_id: a.jobId, segment_id: a.segmentId, source_lang: a.sourceLang, target_lang: a.targetLang,
      confirmed_by: a.userId, confirmed_at: new Date().toISOString(),
    },
  })));
}

export const TAG_RULES = ["tag_mismatch", "tag_placement"];

export async function settleTagFindings(segmentIds: string[], action = "edit"): Promise<void> {
  const supabase = await getServiceClient();
  for (let i = 0; i < segmentIds.length; i += 200) {
    await supabase.from("qa_findings").update({ resolved_at: new Date().toISOString(), reviewer_action: action })
      .in("segment_id", segmentIds.slice(i, i + 200)).in("rule", TAG_RULES).is("resolved_at", null);
  }
}

export async function saveSegmentText(input: {
  me: EditActor;
  segmentId: string;
  target: string;
  confirm: boolean;
  /** Omit to leave the stored origin alone. */
  origin?: TargetOrigin;
  /** The text the caller was looking at; the save is refused when it has changed since. */
  expected?: string;
  viaImport?: boolean;
}): Promise<SaveSegmentResult> {
  const { me, segmentId } = input;
  const supabase = await getServiceClient();
  const { data: seg } = await supabase
    .from("segments")
    .select("id, job_id, seq, source_text, target_text, status, meta, jobs!inner(assigned_to, status, source_lang, target_lang)")
    .eq("id", segmentId)
    .maybeSingle();
  if (!seg) return { ok: false, error: "Segment not found" };

  const job = (seg as unknown as { jobs: { assigned_to: string | null; status: string; source_lang: string; target_lang: string } }).jobs;
  const access = jobEditAccess(me, job);
  if (!access.ok) return { ok: false, error: access.reason };

  const before = (seg.target_text as string | null) ?? "";
  if (input.expected !== undefined && before !== input.expected) {
    return { ok: false, error: "This row was changed by someone else in the meantime" };
  }

  let trimmed = input.target.trim();
  const wantConfirm = input.confirm && trimmed.length > 0;
  // A confirmed translation carries the source's tags. Where their place is
  // certain they are put in here; otherwise the editor and QA keep asking.
  const kinds = tagKinds((seg.meta as { tags?: unknown } | null)?.tags);
  if (wantConfirm) {
    const placed = placeTags(seg.source_text, trimmed, kinds);
    if (placed.sure) trimmed = placed.text.trim();
  }
  const newStatus = wantConfirm ? "translated" : trimmed.length > 0 ? "draft" : "untranslated";
  const now = new Date().toISOString();

  const update: Record<string, unknown> = {
    target_text: trimmed,
    status: newStatus,
    confirmed_by: wantConfirm ? me.id : null,
    confirmed_at: wantConfirm ? now : null,
  };
  // An emptied target starts fresh; otherwise the origin changes only when the caller knows it.
  if (trimmed.length === 0) update.target_origin = null;
  else if (input.origin) update.target_origin = input.origin;

  const { error } = await supabase.from("segments").update(update).eq("id", segmentId);
  if (error) return { ok: false, error: error.message };

  await recordSegmentEdit({
    me,
    jobId: seg.job_id,
    jobStatus: job.status,
    segmentId,
    seq: seg.seq ?? null,
    action: input.viaImport ? "import" : wantConfirm ? "confirm" : trimmed.length > 0 ? "save" : "clear",
    asStaff: access.asStaff,
    before: { target_text: before, status: seg.status },
    after: { target_text: trimmed, status: newStatus },
  });

  // Only the assigned translator's first edit starts the job; a PM fixing a
  // segment on someone else's (or an unassigned) job leaves the stage alone.
  if (job.status === "assigned" && trimmed.length > 0 && !access.asStaff) {
    await supabase.from("jobs").update({ status: "in_progress" }).eq("id", seg.job_id);
  }

  if (wantConfirm && seg.source_text) {
    await writeToTms({
      jobId: seg.job_id, segmentId, source: seg.source_text, target: trimmed,
      sourceLang: job.source_lang, targetLang: job.target_lang, userId: me.id,
    });
  }
  // Tag findings from an earlier QA run are settled once the tags are right.
  if ((hasTags(seg.source_text) || hasTags(before)) && trimmed && !checkTags(seg.source_text, trimmed, kinds)) await settleTagFindings([segmentId]);
  return { ok: true, jobId: seg.job_id, status: newStatus, target: trimmed };
}
