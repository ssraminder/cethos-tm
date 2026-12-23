/**
 * GET /api/admin/test-jobs/deliveries
 *
 * Lets the vendor portal collect delivered translator tests. The portal polls
 * this every few minutes (edge function cvp-sync-tm-deliveries), marks its
 * cvp_test_submissions rows as submitted and starts the grading.
 *
 * Auth: Bearer API key with scope=test_provisioning, the same key the portal
 * already uses to create the tests. If the portal can send a test, it can also
 * collect it, so there is no second secret to go missing.
 *
 * ?since=<ISO time>          list tests delivered at or after this time:
 *                            { deliveries: [{ test_submission_id, job_id, submitted_at }] }
 * ?test_submission_id=<uuid> one delivered test, with its translation:
 *                            { delivery: { ..., submitted_content } }
 *
 * Only jobs with a submitted_at are returned. Tests delivered before
 * submitted_at was recorded (2026-12-22) are left out on purpose: collecting
 * them would grade months-old tests all at once.
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyApiKey } from "@/lib/api-keys";
import { buildSubmissionTextForJob, parseTestSubmissionId, TEST_SUBMISSION_REF_PREFIX } from "@/lib/jobs/test-submission";
import { getServiceClient } from "@/lib/supabase/server";
import { readAll } from "@/lib/supabase/read-all";

export const dynamic = "force-dynamic";

const QuerySchema = z.union([
  z.object({ test_submission_id: z.string().uuid() }),
  z.object({ since: z.string().datetime({ offset: true }) }),
]);

interface JobRow {
  id: string;
  external_ref: string;
  submitted_at: string;
}

const COLUMNS = "id, external_ref, submitted_at";

export async function GET(req: NextRequest) {
  const apiKey = (req.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1];
  if (!apiKey) return NextResponse.json({ error: "Missing Bearer token" }, { status: 401 });
  if (!(await verifyApiKey(apiKey, "test_provisioning"))) {
    return NextResponse.json({ error: "Invalid or revoked API key" }, { status: 401 });
  }

  const parsed = QuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json({ error: "Pass since or test_submission_id" }, { status: 422 });
  }

  const supabase = await getServiceClient();

  if ("test_submission_id" in parsed.data) {
    const submissionId = parsed.data.test_submission_id.toLowerCase();
    const { data, error } = await supabase
      .from("jobs")
      .select(COLUMNS)
      .eq("job_class", "test")
      .eq("status", "submitted")
      .eq("external_ref", `${TEST_SUBMISSION_REF_PREFIX}${submissionId}`)
      .not("submitted_at", "is", null)
      .maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "No delivered test for this id" }, { status: 404 });
    const job = data as JobRow;
    try {
      return NextResponse.json({
        delivery: {
          test_submission_id: submissionId,
          job_id: job.id,
          submitted_at: job.submitted_at,
          submitted_content: await buildSubmissionTextForJob(job.id),
        },
      });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
  }

  const since = parsed.data.since;
  try {
    const jobs = await readAll<JobRow>((from, to) =>
      supabase
        .from("jobs")
        .select(COLUMNS)
        .eq("job_class", "test")
        .eq("status", "submitted")
        .gte("submitted_at", since)
        .order("submitted_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    );
    return NextResponse.json({
      deliveries: jobs.flatMap((j) => {
        const submissionId = parseTestSubmissionId(j.external_ref);
        return submissionId ? [{ test_submission_id: submissionId, job_id: j.id, submitted_at: j.submitted_at }] : [];
      }),
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
