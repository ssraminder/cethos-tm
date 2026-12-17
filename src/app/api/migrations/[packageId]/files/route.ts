import { NextRequest, NextResponse } from "next/server";
import { verifyApiKey } from "@/lib/api-keys";
import { getCurrentUser } from "@/lib/auth/current-user";
import { isStaffRole } from "@/lib/jobs/edit-access";
import { exportJobAsTxlf } from "@/lib/jobs/txlf-export";
import { exportPackageZip, getPackage, packageProgress } from "@/lib/ecoa/migration/packages";

export const maxDuration = 120;

/**
 * GET: all the package's .txlf files with the translations written in.
 * One .zip by default; ?format=json gives each file (base64) with its
 * progress, for the portal (&job=<id> for one file, which keeps the reply
 * small; &content=0 for the list only). For staff, or a tms_ingest key.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await ctx.params;
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (token) {
    if (!(await verifyApiKey(token, "tms_ingest"))) return NextResponse.json({ error: "Invalid or revoked API key" }, { status: 401 });
  } else if (!isStaffRole((await getCurrentUser()).role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const pkg = /^[0-9a-f-]{36}$/i.test(packageId) ? await getPackage(packageId) : null;
  if (!pkg) return NextResponse.json({ error: "Package not found" }, { status: 404 });
  try {
    if (req.nextUrl.searchParams.get("format") === "json") {
      const only = req.nextUrl.searchParams.get("job");
      const progress = (await packageProgress(packageId)).filter((f) => !only || f.id === only);
      const withContent = req.nextUrl.searchParams.get("content") !== "0";
      const files = [];
      for (const f of progress) {
        const out = withContent ? await exportJobAsTxlf(f.id) : null;
        if (out && "error" in out) throw new Error(`${f.filename}: ${out.error}`);
        files.push({
          filename: f.filename, job_id: f.id, status: f.status, rows: f.rows, confirmed: f.confirmed,
          ...(out ? { tag_problems: out.unresolvedTags, b64: out.buffer.toString("base64") } : {}),
        });
      }
      return NextResponse.json({ package_id: pkg.id, reference: pkg.reference, status: pkg.status, files }, { headers: { "Cache-Control": "no-store" } });
    }
    const { buffer, files, tagProblems } = await exportPackageZip(packageId);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${pkg.reference}_${pkg.target_lang}_txlf.zip"`,
        "Cache-Control": "no-store",
        "X-Files": String(files),
        ...(tagProblems.length > 0 ? { "X-Tag-Problems": encodeURIComponent(tagProblems.join("; ")).slice(0, 4000) } : {}),
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not export the files" }, { status: 400 });
  }
}
