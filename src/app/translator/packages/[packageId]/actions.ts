"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth/current-user";
import { confirmMatchingRows, deliverPackageFiles, packageAccess } from "@/lib/ecoa/migration/review";
import { importWorkbook, type ImportResult } from "@/lib/ecoa/migration/workbook";
import { runPackageQa, type QaCounts } from "@/lib/ecoa/migration/qa";

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (e: unknown): { ok: false; error: string } => ({ ok: false, error: e instanceof Error ? e.message : "Something went wrong." });

export async function importWorkbookAction(packageId: string, formData: FormData): Promise<Result<ImportResult>> {
  const me = await getCurrentUser();
  try {
    const access = await packageAccess(packageId, me);
    if (!access) return { ok: false, error: "Package not found." };
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose the reviewed Excel file first." };
    if (!/\.xlsx$/i.test(file.name)) return { ok: false, error: "Choose the .xlsx file you downloaded from this page." };
    const res = await importWorkbook(access, me, Buffer.from(await file.arrayBuffer()));
    revalidatePath(`/translator/packages/${packageId}`);
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}

/** Run the automatic checks on every file of the package the caller may see. */
export async function runQaCheckAction(packageId: string): Promise<Result<QaCounts & { files: number; skipped: string[] }>> {
  const me = await getCurrentUser();
  try {
    const access = await packageAccess(packageId, me);
    if (!access) return { ok: false, error: "Package not found." };
    const res = await runPackageQa(access.jobIds, me.id);
    revalidatePath(`/translator/packages/${packageId}`);
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}

export async function confirmMatchingAction(packageId: string): Promise<Result<{ confirmed: number; skippedFiles: number }>> {
  const me = await getCurrentUser();
  try {
    const access = await packageAccess(packageId, me);
    if (!access) return { ok: false, error: "Package not found." };
    const res = await confirmMatchingRows(me, access.jobIds);
    revalidatePath(`/translator/packages/${packageId}`);
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}

export async function deliverAllAction(packageId: string): Promise<Result<{ delivered: number; problems: string[] }>> {
  const me = await getCurrentUser();
  try {
    const access = await packageAccess(packageId, me);
    if (!access) return { ok: false, error: "Package not found." };
    const res = await deliverPackageFiles(me, access.jobIds);
    revalidatePath(`/translator/packages/${packageId}`);
    return { ok: true, ...res };
  } catch (e) {
    return fail(e);
  }
}
