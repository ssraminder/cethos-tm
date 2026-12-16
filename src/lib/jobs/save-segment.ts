/**
 * Save (and optionally confirm) one segment's translation. Shared by the
 * editor and the Excel import so both follow the same rules: who may edit,
 * history, job stage, and the translation memory on confirm.
 */
import { getServiceClient } from "@/lib/supabase/server";
import { upsertTmUnit } from "@/lib/tm/default-tm";
import { jobEditAccess, recordSegmentEdit, type EditActor } from "@/lib/jobs/edit-access";

export const TARGET_ORIGINS = ["human", "mt", "mt_edited", "tm", "tm_edited", "copied_source", "prepared", "prepared_edited"] as const;
export type TargetOrigin = (typeof TARGET_ORIGINS)[number];

export type SaveSegmentResult = { ok: true; jobId: string; status: string } | { ok: false; error: string };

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
    .select("id, job_id, seq, source_text, target_text, status, jobs!inner(assigned_to, status, source_lang, target_lang)")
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

  const trimmed = input.target.trim();
  const wantConfirm = input.confirm && trimmed.length > 0;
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

  // Confirmed pairs go into every TM attached to the job. Each TM row carries
  // where it came from, so confirming the same segment again with a new
  // translation replaces its earlier row instead of adding another.
  if (wantConfirm && seg.source_text) {
    const { data: tms } = await supabase.from("job_resources").select("resource_id").eq("job_id", seg.job_id).eq("resource_type", "tm");
    await Promise.all((tms ?? []).map((r) => upsertTmUnit({
      tm_id: r.resource_id,
      source_text: seg.source_text,
      target_text: trimmed,
      provenance: {
        job_id: seg.job_id, segment_id: segmentId, source_lang: job.source_lang, target_lang: job.target_lang,
        confirmed_by: me.id, confirmed_at: now,
      },
    })));
  }
  return { ok: true, jobId: seg.job_id, status: newStatus };
}
