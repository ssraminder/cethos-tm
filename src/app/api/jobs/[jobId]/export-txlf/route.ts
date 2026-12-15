import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getServiceClient } from "@/lib/supabase/server";
import { exportJobAsTxlf } from "@/lib/jobs/txlf-export";

export async function GET(_req: Request, ctx: { params: Promise<{ jobId: string }> }) {
  const me = await getCurrentUser();
  const { jobId } = await ctx.params;

  const supabase = await getServiceClient();
  const { data: job } = await supabase
    .from("jobs")
    .select("assigned_to, reviewer_id")
    .eq("id", jobId)
    .maybeSingle();
  if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

  const isStaff = me.role === "admin" || me.role === "pm";
  if (!isStaff && job.assigned_to !== me.id && job.reviewer_id !== me.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const result = await exportJobAsTxlf(jobId);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });

  // The filename has # and spaces; send an ASCII fallback plus the exact UTF-8 name.
  const ascii = result.filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new NextResponse(new Uint8Array(result.buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/x-xliff+xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
      "X-Units-Updated": String(result.updated),
      ...(result.unresolvedTags.length > 0 ? { "X-Unresolved-Tags": result.unresolvedTags.join(",") } : {}),
    },
  });
}
