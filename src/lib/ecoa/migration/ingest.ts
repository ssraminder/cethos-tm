/** Take in a whole package sent by the portal. The API route checks the key and calls this. */
import { z } from "zod";
import { audit } from "@/lib/auth/audit";
import { defaultThirdPartyAiForClient } from "@/lib/ai-policy";
import { getServiceClient } from "@/lib/supabase/server";
import { addPackageFile, comparePackage, createPackage, packageJobs, type AddedFile } from "./packages";

export const IngestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  external_ref: z.string().min(1).max(128),
  source_lang: z.string().min(2).max(10),
  target_lang: z.string().min(2).max(10),
  client_external_ref: z.string().max(128).optional(),
  assigned_to_email: z.string().email().optional(),
  deadline: z.string().optional(),
  instructions: z.string().max(20_000).optional(),
  third_party_ai_allowed: z.boolean().optional(),
  files: z.array(z.object({
    filename: z.string().min(1).max(256),
    url: z.string().url().optional(),
    b64: z.string().optional(),
  }).refine((f) => f.url || f.b64, "Each file needs url or b64")).min(1).max(200),
});

export type IngestInput = z.infer<typeof IngestSchema>;
export interface IngestKey { id: string; client_id?: string | null; created_by?: string | null }

export async function ingestPackage(p: IngestInput, key: IngestKey): Promise<{ status: number; body: Record<string, unknown> }> {
  const sb = await getServiceClient();
  let clientId: string | null = key.client_id ?? null;
  if (p.client_external_ref) {
    const { data } = await sb.from("clients").select("id").eq("external_ref", p.client_external_ref).maybeSingle();
    clientId = data?.id ?? clientId;
  }
  let assignee: string | null = null;
  if (p.assigned_to_email) {
    const { data } = await sb.from("profiles").select("id").ilike("email", p.assigned_to_email).maybeSingle();
    assignee = data?.id ?? null;
  }
  const createdBy = key.created_by ?? assignee;
  if (!createdBy) return { status: 422, body: { error: "Cannot determine creator: API key has no owner and no assignee resolved." } };

  const pkg = await createPackage({
    name: p.name, source_lang: p.source_lang, target_lang: p.target_lang, instructions: p.instructions, client_id: clientId,
    assigned_to: assignee, deadline: p.deadline ?? null, external_ref: p.external_ref, created_by: createdBy,
    third_party_ai_allowed: p.third_party_ai_allowed ?? await defaultThirdPartyAiForClient(clientId),
  });
  const results: AddedFile[] = [];
  for (const f of p.files) {
    let buffer: Buffer;
    if (f.b64) buffer = Buffer.from(f.b64, "base64");
    else {
      const res = await fetch(f.url!);
      if (!res.ok) { results.push({ ok: false, filename: f.filename, error: `Could not fetch the file (${res.status})` }); continue; }
      buffer = Buffer.from(await res.arrayBuffer());
    }
    results.push(...await addPackageFile(pkg, f.filename, buffer, { id: createdBy }));
  }
  const jobs = await packageJobs(pkg.id);
  const already = (r: AddedFile) => !r.ok && /already in the package/.test(r.error);
  if (jobs.length === 0) {
    return { status: 422, body: { error: "No .txlf file could be read", package_id: pkg.id, files: results } };
  }
  const added = results.some((r) => r.ok);
  const summary = added || !pkg.compared_at ? await comparePackage(pkg.id, { id: createdBy, role: "pm" }) : null;
  await audit({
    category: "job", action: "migration_package_ingested", actorId: key.created_by, targetType: "migration_package", targetId: pkg.id,
    meta: { api_key_id: key.id, external_ref: p.external_ref, files: results.length, jobs: jobs.length },
  });
  return { status: added ? 201 : 200, body: {
    package_id: pkg.id, reference: pkg.reference, jobs: jobs.map((j) => ({ job_id: j.id, filename: j.source_filename })), summary,
    problems: results.filter((r) => !r.ok && !already(r)),
  } };
}
