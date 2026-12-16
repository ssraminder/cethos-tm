"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { audit } from "@/lib/auth/audit";
import { requireRole } from "@/lib/auth/current-user";
import { getServiceClient } from "@/lib/supabase/server";
import { defaultThirdPartyAiForClient } from "@/lib/ai-policy";
import { addPackageFile, BUCKET, comparePackage, createPackage, getPackage, safeName, type AddedFile, type CompareSummary } from "@/lib/ecoa/migration/packages";
import { draftNextBatch, type DraftBatchResult } from "@/lib/ecoa/migration/draft";
import { confirmMatchingRows } from "@/lib/ecoa/migration/review";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (e: unknown): { ok: false; error: string } => ({ ok: false, error: e instanceof Error ? e.message : "Something went wrong." });
const staff = () => requireRole(["admin", "pm"]);
const page = (id: string) => `/pm/migrations/${id}`;

const CreateSchema = z.object({
  name: z.string().trim().min(1, "Give the package a name.").max(200),
  source_lang: z.string().min(2).max(10),
  target_lang: z.string().min(2).max(10),
  client_id: z.string().uuid().optional(),
  project_id: z.string().uuid().optional(),
  assigned_to: z.string().uuid().optional(),
  deadline: z.string().optional(),
  instructions: z.string().max(20_000).optional(),
  submission_id: z.string().uuid(),
});

async function checkAssignee(projectId: string | null, userId: string): Promise<string | null> {
  const sb = await getServiceClient();
  const { data: person } = await sb.from("profiles").select("id, role, status").eq("id", userId).maybeSingle();
  if (!person || person.status !== "active") return "Choose an active linguist.";
  if (!projectId) return null;
  const { data: pool } = await sb.from("project_vendors").select("vendor_id").eq("project_id", projectId);
  if ((pool ?? []).length > 0 && !pool!.some((p) => p.vendor_id === userId)) return "This linguist isn't in the project's vendor pool.";
  return null;
}

export async function createPackageAction(formData: FormData): Promise<void> {
  const me = await staff();
  const back = (msg: string): never => redirect(`/pm/migrations/new?error=${encodeURIComponent(msg)}`);
  const parsed = CreateSchema.safeParse(Object.fromEntries([...formData.entries()].filter(([, v]) => v !== "")));
  if (!parsed.success) return back(parsed.error.issues[0]?.message ?? "Check the form.");
  const p = parsed.data;
  const sb = await getServiceClient();
  let clientId = p.client_id ?? null;
  if (p.project_id) {
    if (me.role !== "admin") {
      const { data: can } = await sb.rpc("can_manage_project", { p_project_id: p.project_id });
      if (!can) return back("You don't have access to that project.");
    }
    const { data: proj } = await sb.from("projects").select("client_id").eq("id", p.project_id).maybeSingle();
    clientId = clientId ?? proj?.client_id ?? null;
  }
  if (p.assigned_to) {
    const problem = await checkAssignee(p.project_id ?? null, p.assigned_to);
    if (problem) return back(problem);
  }
  let id = "";
  try {
    const pkg = await createPackage({
      name: p.name, source_lang: p.source_lang, target_lang: p.target_lang, instructions: p.instructions, client_id: clientId,
      project_id: p.project_id, assigned_to: p.assigned_to, deadline: p.deadline ? new Date(p.deadline).toISOString() : null,
      // Follows the client's setting; a PM can turn it on for one package when there is no client.
      third_party_ai_allowed: await defaultThirdPartyAiForClient(clientId),
      submission_id: p.submission_id, created_by: me.id,
    });
    id = pkg.id;
    await audit({ category: "job", action: "migration_package_created", actorId: me.id, actorEmail: me.email, targetType: "migration_package", targetId: id, meta: { reference: pkg.reference } });
  } catch (e) {
    return back(e instanceof Error ? e.message : "Could not create the package.");
  }
  redirect(page(id));
}

/** A one-time address the browser sends a file to, so large files do not pass through this server. */
export async function startUploadAction(packageId: string, filename: string): Promise<Result<{ path: string; token: string }>> {
  await staff();
  if (!(await getPackage(packageId))) return { ok: false, error: "Package not found." };
  const sb = await getServiceClient();
  const path = `migrations/${packageId}/incoming/${crypto.randomUUID()}-${safeName(filename)}`;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: error?.message ?? "Could not start the upload." };
  return { ok: true, path, token: data.token };
}

export async function finishUploadAction(packageId: string, path: string, filename: string): Promise<Result<{ added: AddedFile[] }>> {
  const me = await staff();
  try {
    const pkg = await getPackage(packageId);
    if (!pkg || !path.startsWith(`migrations/${packageId}/incoming/`) || path.includes("..")) return { ok: false, error: "Package not found." };
    const sb = await getServiceClient();
    const { data, error } = await sb.storage.from(BUCKET).download(path);
    if (error || !data) return { ok: false, error: "The file did not arrive. Please try again." };
    const added = await addPackageFile(pkg, filename, Buffer.from(await data.arrayBuffer()), me);
    await sb.storage.from(BUCKET).remove([path]);
    revalidatePath(page(packageId));
    return { ok: true, added };
  } catch (e) {
    return fail(e);
  }
}

export async function compareAction(packageId: string): Promise<Result<{ summary: CompareSummary }>> {
  const me = await staff();
  try {
    const summary = await comparePackage(packageId, me);
    revalidatePath(page(packageId));
    return { ok: true, summary };
  } catch (e) {
    return fail(e);
  }
}

export async function draftBatchAction(packageId: string): Promise<Result<DraftBatchResult>> {
  const me = await staff();
  try {
    const res = await draftNextBatch(packageId, me);
    if (res.remaining === 0) revalidatePath(page(packageId));
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}

export async function confirmMatchingAction(packageId: string): Promise<Result<{ confirmed: number; skippedFiles: number }>> {
  const me = await staff();
  try {
    const sb = await getServiceClient();
    const { data } = await sb.from("jobs").select("id").eq("package_id", packageId);
    const res = await confirmMatchingRows(me, (data ?? []).map((j) => j.id));
    revalidatePath(page(packageId));
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}

const RefSchema = z.object({
  reference_id: z.string().uuid(),
  package_id: z.string().uuid(),
  kind: z.enum(["paper_source", "paper_target", "instructions", "xcompare_report"]),
  job_id: z.string().uuid().optional(),
});

/** Correct what a document is, or tie it to one file. */
export async function updateReferenceAction(formData: FormData): Promise<void> {
  await staff();
  const p = RefSchema.parse(Object.fromEntries([...formData.entries()].filter(([, v]) => v !== "")));
  const sb = await getServiceClient();
  const { data: ref } = await sb.from("migration_references").select("kind").eq("id", p.reference_id).eq("package_id", p.package_id).maybeSingle();
  if (!ref) return;
  // A report holds rows, a document holds text; one cannot become the other.
  const kind = ref.kind === "xcompare_report" || p.kind === "xcompare_report" ? ref.kind : p.kind;
  if (p.job_id) {
    const { data: job } = await sb.from("jobs").select("id").eq("id", p.job_id).eq("package_id", p.package_id).maybeSingle();
    if (!job) return;
  }
  await sb.from("migration_references").update({ kind, job_id: p.job_id ?? null }).eq("id", p.reference_id);
  revalidatePath(page(p.package_id));
}

export async function removeReferenceAction(formData: FormData): Promise<void> {
  await staff();
  const id = z.string().uuid().parse(formData.get("reference_id"));
  const packageId = z.string().uuid().parse(formData.get("package_id"));
  const sb = await getServiceClient();
  const { data: ref } = await sb.from("migration_references").select("storage_path").eq("id", id).eq("package_id", packageId).maybeSingle();
  if (!ref) return;
  await sb.from("migration_references").delete().eq("id", id);
  await sb.storage.from(BUCKET).remove([ref.storage_path]);
  revalidatePath(page(packageId));
}

/** Give every open file to one linguist. */
export async function assignPackageAction(formData: FormData): Promise<void> {
  const me = await staff();
  const packageId = z.string().uuid().parse(formData.get("package_id"));
  const raw = String(formData.get("assigned_to") ?? "");
  const userId = raw ? z.string().uuid().parse(raw) : null;
  const pkg = await getPackage(packageId);
  if (!pkg) return;
  if (userId) {
    const problem = await checkAssignee(pkg.project_id, userId);
    if (problem) redirect(`${page(packageId)}?error=${encodeURIComponent(problem)}`);
  }
  const sb = await getServiceClient();
  const now = new Date().toISOString();
  if (userId) {
    await sb.from("jobs").update({ assigned_to: userId, status: "assigned" }).eq("package_id", packageId).eq("status", "draft");
    await sb.from("jobs").update({ assigned_to: userId }).eq("package_id", packageId).in("status", ["assigned", "in_progress", "revision_requested"]);
  } else {
    await sb.from("jobs").update({ assigned_to: null, status: "draft" }).eq("package_id", packageId).in("status", ["assigned", "in_progress"]);
  }
  await sb.from("migration_packages").update({
    assigned_to: userId, updated_at: now,
    ...(["draft", "compared", "in_review"].includes(pkg.status) ? { status: userId && pkg.compared_at ? "in_review" : pkg.compared_at ? "compared" : "draft" } : {}),
  }).eq("id", packageId);
  await audit({ category: "job", action: "migration_package_assigned", actorId: me.id, actorEmail: me.email, targetType: "migration_package", targetId: packageId, meta: { assigned_to: userId } });
  revalidatePath(page(packageId));
}

export async function saveInstructionsAction(formData: FormData): Promise<void> {
  await staff();
  const packageId = z.string().uuid().parse(formData.get("package_id"));
  const text = z.string().max(20_000).parse(formData.get("instructions") ?? "");
  const sb = await getServiceClient();
  await sb.from("migration_packages").update({ instructions: text.trim(), updated_at: new Date().toISOString() }).eq("id", packageId);
  revalidatePath(page(packageId));
}

/** Turn third-party AI on or off for the package and its files. A client that does not allow it cannot be overridden here. */
export async function setPackageAiAction(formData: FormData): Promise<void> {
  const me = await staff();
  const packageId = z.string().uuid().parse(formData.get("package_id"));
  const on = formData.get("allowed") === "1";
  const pkg = await getPackage(packageId);
  if (!pkg) return;
  if (on && pkg.client_id && !(await defaultThirdPartyAiForClient(pkg.client_id))) {
    redirect(`${page(packageId)}?error=${encodeURIComponent("This client's AI setting is off, so it cannot be turned on for this package. It is changed only after the client agrees in writing; ask an admin.")}`);
  }
  const sb = await getServiceClient();
  await sb.from("migration_packages").update({ third_party_ai_allowed: on, updated_at: new Date().toISOString() }).eq("id", packageId);
  await sb.from("jobs").update({ third_party_ai_allowed: on }).eq("package_id", packageId);
  await audit({ category: "job", action: on ? "third_party_ai_enabled" : "third_party_ai_disabled", actorId: me.id, actorEmail: me.email, targetType: "migration_package", targetId: packageId, meta: {} });
  revalidatePath(page(packageId));
}
