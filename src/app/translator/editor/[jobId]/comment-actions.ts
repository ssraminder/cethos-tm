"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import { addComment, resolveComment } from "@/lib/ecoa/migration/review";

export type CommentActionResult = { ok: true } | { ok: false; error: string };

export async function addCommentAction(segmentId: string, body: string): Promise<CommentActionResult> {
  const me = await getCurrentUser();
  if (!z.string().uuid().safeParse(segmentId).success || typeof body !== "string") return { ok: false, error: "Invalid input" };
  const res = await addComment(me, segmentId, body);
  if (res.ok) revalidatePath(`/translator/editor/${res.jobId}`);
  return res.ok ? { ok: true } : res;
}

export async function resolveCommentAction(commentId: string, resolved: boolean): Promise<CommentActionResult> {
  const me = await getCurrentUser();
  if (!z.string().uuid().safeParse(commentId).success) return { ok: false, error: "Invalid input" };
  const res = await resolveComment(me, commentId, resolved === true);
  if (res.ok) revalidatePath(`/translator/editor/${res.jobId}`);
  return res.ok ? { ok: true } : res;
}
