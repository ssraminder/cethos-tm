/**
 * Link between a test job and the vendor portal's cvp_test_submissions row.
 * The job's external_ref is "test_submission:<UUID>", set when the portal
 * creates the test (src/app/api/admin/test-jobs/create/route.ts).
 */

import { getServiceClient } from "@/lib/supabase/server";

export const TEST_SUBMISSION_REF_PREFIX = "test_submission:";

export function parseTestSubmissionId(externalRef: string | null | undefined): string | null {
  if (!externalRef?.startsWith(TEST_SUBMISSION_REF_PREFIX)) return null;
  const id = externalRef.slice(TEST_SUBMISSION_REF_PREFIX.length).trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

/** The translation as one block of text, in segment order: what the grader reads. */
export async function buildSubmissionTextForJob(jobId: string): Promise<string> {
  const supabase = await getServiceClient();
  const { data, error } = await supabase
    .from("segments")
    .select("seq, target_text")
    .eq("job_id", jobId)
    .order("seq", { ascending: true });
  if (error) throw new Error(`segments_query_failed: ${error.message}`);
  return ((data ?? []) as Array<{ target_text: string | null }>)
    .map((r) => (r.target_text ?? "").trim())
    .filter((t) => t.length > 0)
    .join("\n\n");
}
