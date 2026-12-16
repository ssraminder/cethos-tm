import { NextResponse } from "next/server";
import JSZip from "jszip";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getServiceClient } from "@/lib/supabase/server";
import { canManageProject } from "@/lib/jobs/project-files";
import { safeName } from "@/lib/jobs/storage-name";
import { GET as docx } from "@/app/api/jobs/[jobId]/export-docx/route";
import { GET as json } from "@/app/api/jobs/[jobId]/export-json/route";
import { GET as pptx } from "@/app/api/jobs/[jobId]/export-pptx/route";
import { GET as sdlxliff } from "@/app/api/jobs/[jobId]/export-sdlxliff/route";
import { GET as txlf } from "@/app/api/jobs/[jobId]/export-txlf/route";
import { GET as xlsx } from "@/app/api/jobs/[jobId]/export-xlsx/route";

export const maxDuration = 120;

// Each file is made by the same code as its own download button.
const EXPORT: Record<string, typeof docx> = { docx, json, pptx, sdlxliff, sdlppx: sdlxliff, txlf, xlsx };

function nameOf(res: Response, fallback: string): string {
  const h = res.headers.get("content-disposition") ?? "";
  const exact = h.match(/filename\*=UTF-8''([^;]+)/)?.[1];
  return exact ? decodeURIComponent(exact) : h.match(/filename="([^"]+)"/)?.[1] ?? fallback;
}

/** GET: every file of the project in its original format, with the translations written in, as one .zip. */
export async function GET(req: Request, ctx: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await ctx.params;
  const me = await getCurrentUser();
  if (!/^[0-9a-f-]{36}$/i.test(projectId) || !(await canManageProject(me, projectId))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const sb = await getServiceClient();
  const [{ data: project }, { data: jobs }] = await Promise.all([
    sb.from("projects").select("name, reference").eq("id", projectId).maybeSingle(),
    sb.from("jobs").select("id, reference, source_filename, source_format, target_lang").eq("project_id", projectId).neq("status", "cancelled").order("source_filename"),
  ]);
  if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

  const zip = new JSZip();
  const left: string[] = [];
  const folders = new Set((jobs ?? []).map((j) => j.target_lang)).size > 1;
  for (const j of jobs ?? []) {
    const make = EXPORT[j.source_format];
    if (!make) { left.push(`${j.source_filename} (${j.reference}): download it from its job page.`); continue; }
    const res = await make(req, { params: Promise.resolve({ jobId: j.id }) });
    if (!res.ok) { left.push(`${j.source_filename} (${j.reference}): ${((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "could not be made"}`); continue; }
    const dir = folders ? `${j.target_lang}/` : "";
    const name = nameOf(res, j.source_filename);
    // Two files with one name: keep both.
    zip.file(zip.file(dir + name) ? `${dir}${j.reference}/${name}` : dir + name, Buffer.from(await res.arrayBuffer()));
  }
  if (left.length > 0) zip.file("NOT INCLUDED.txt", `${left.join("\r\n")}\r\n`);
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return new NextResponse(new Uint8Array(buffer), {
    headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${safeName(project.reference || project.name) || "project"}.zip"`, "Cache-Control": "no-store" },
  });
}
