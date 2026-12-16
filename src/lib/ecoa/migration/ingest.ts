/** Take in a whole package sent by the portal. The API route checks the key and calls this. */
import JSZip from "jszip";
import { z } from "zod";
import { audit } from "@/lib/auth/audit";
import { defaultThirdPartyAiForClient } from "@/lib/ai-policy";
import { getServiceClient } from "@/lib/supabase/server";
import { parseTxlf } from "@/lib/xliff/txlf";
import { addPackageFile, assignPackage, comparePackage, createPackage, getPackage, packageJobs, type AddedFile } from "./packages";

export const IngestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  external_ref: z.string().min(1).max(128),
  /** The portal's workflow step. Several steps of one order can share a package. */
  step_id: z.string().uuid().optional(),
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

const base = (code: string) => code.toLowerCase().split("-")[0];

/**
 * The portal may say "mr" where the files say "mr-IN". Files name their own
 * languages, so use theirs when it is the same language. Files for other
 * languages may be in the same order; they are left out when added.
 */
async function resolveLanguages(files: Array<{ filename: string; buffer: Buffer }>, source: string, target: string): Promise<{ source: string; target: string } | { error: string }> {
  const pairs: Array<{ source: string; target: string }> = [];
  const read = (buf: Buffer) => {
    try {
      const t = parseTxlf(buf);
      if (t.target_lang) pairs.push({ source: t.source_lang || source, target: t.target_lang });
    } catch { /* reported when the file is added */ }
  };
  for (const f of files) {
    if (/\.txlf$/i.test(f.filename)) read(f.buffer);
    else if (/\.zip$/i.test(f.filename)) {
      try {
        const zip = await JSZip.loadAsync(f.buffer);
        for (const e of Object.values(zip.files)) if (!e.dir && /\.txlf$/i.test(e.name) && !/__MACOSX/.test(e.name)) read(await e.async("nodebuffer"));
      } catch { /* reported when the file is added */ }
    }
  }
  if (pairs.length === 0) return { source, target };
  const found = [...new Set(pairs.map((x) => x.target))];
  const same = found.filter((t) => t.toLowerCase() === target.toLowerCase());
  const close = same.length > 0 ? same : found.filter((t) => base(t) === base(target));
  if (close.length === 0) return { error: `The .txlf files are for ${found.join(", ")}, not ${target}.` };
  if (close.length > 1) return { error: `The .txlf files are for more than one kind of ${target}: ${close.join(", ")}. Set the exact language on the step.` };
  return pairs.find((x) => x.target === close[0])!;
}

export async function ingestPackage(p: IngestInput, key: IngestKey): Promise<{ status: number; body: Record<string, unknown> }> {
  const sb = await getServiceClient();
  let clientId: string | null = key.client_id ?? null;
  if (p.client_external_ref) {
    const { data } = await sb.from("clients").select("id").eq("external_ref", p.client_external_ref).maybeSingle();
    clientId = data?.id ?? clientId;
  }
  let assignee: string | null = null;
  if (p.assigned_to_email) {
    const { data } = await sb.from("profiles").select("id").ilike("email", p.assigned_to_email.replace(/[%_\\]/g, "\\$&")).maybeSingle();
    assignee = data?.id ?? null;
  }
  const createdBy = key.created_by ?? assignee;
  if (!createdBy) return { status: 422, body: { error: "Cannot determine creator: API key has no owner and no assignee resolved." } };

  const results: AddedFile[] = [];
  const fetched: Array<{ filename: string; buffer: Buffer }> = [];
  for (const f of p.files) {
    if (f.b64) { fetched.push({ filename: f.filename, buffer: Buffer.from(f.b64, "base64") }); continue; }
    const res = await fetch(f.url!);
    if (!res.ok) { results.push({ ok: false, filename: f.filename, error: `Could not fetch the file (${res.status})` }); continue; }
    fetched.push({ filename: f.filename, buffer: Buffer.from(await res.arrayBuffer()) });
  }
  const langs = await resolveLanguages(fetched, p.source_lang, p.target_lang);
  if ("error" in langs) return { status: 422, body: { error: langs.error } };

  const pkg = await createPackage({
    name: p.name, source_lang: langs.source, target_lang: langs.target, instructions: p.instructions, client_id: clientId,
    assigned_to: assignee, deadline: p.deadline ?? null, external_ref: p.external_ref, created_by: createdBy,
    third_party_ai_allowed: p.third_party_ai_allowed ?? await defaultThirdPartyAiForClient(clientId),
  });
  for (const f of fetched) results.push(...await addPackageFile(pkg, f.filename, f.buffer, { id: createdBy }));
  const jobs = await packageJobs(pkg.id);
  const already = (r: AddedFile) => !r.ok && /already in the package/.test(r.error);
  if (jobs.length === 0) {
    return { status: 422, body: { error: "No .txlf file could be read", package_id: pkg.id, files: results } };
  }
  const meta = (pkg.meta ?? {}) as { step_ids?: string[] };
  const steps = new Set(meta.step_ids ?? []);
  const changes: Record<string, unknown> = {};
  if (p.step_id && !steps.has(p.step_id)) changes.meta = { ...meta, step_ids: [...steps, p.step_id] };
  // A later call may turn outside AI off, never on.
  if (p.third_party_ai_allowed === false && pkg.third_party_ai_allowed) {
    changes.third_party_ai_allowed = false;
    await sb.from("jobs").update({ third_party_ai_allowed: false }).eq("package_id", pkg.id);
  }
  if (Object.keys(changes).length > 0) {
    const { error } = await sb.from("migration_packages").update(changes).eq("id", pkg.id);
    if (error) throw new Error(`Could not update the package: ${error.message}`);
  }

  const added = results.some((r) => r.ok);
  const summary = added || !pkg.compared_at ? await comparePackage(pkg.id, { id: createdBy, role: "pm" }) : null;
  // The first step of the order may have had no linguist yet.
  const current = await getPackage(pkg.id);
  if (assignee && current && !current.assigned_to) await assignPackage(current, assignee);
  await audit({
    category: "job", action: "migration_package_ingested", actorId: key.created_by, targetType: "migration_package", targetId: pkg.id,
    meta: { api_key_id: key.id, external_ref: p.external_ref, files: results.length, jobs: jobs.length },
  });
  return { status: added ? 201 : 200, body: {
    package_id: pkg.id, reference: pkg.reference, assigned: !!(current?.assigned_to ?? assignee), jobs: jobs.map((j) => ({ job_id: j.id, filename: j.source_filename })), summary,
    source_lang: pkg.source_lang, target_lang: pkg.target_lang,
    problems: results.filter((r) => !r.ok && !already(r)),
  } };
}
