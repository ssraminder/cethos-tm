"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getServerClient, getServiceClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/current-user";
import {
  detectFormat,
  resolveContentType,
  extractText,
  extractParagraphsWithTags,
  type SupportedFormat,
} from "@/lib/jobs/extraction";
import { segmentText, totalWords, type Segment } from "@/lib/jobs/segmentation";
import { parseXliff } from "@/lib/xliff/parse";
import { parseSdlXliff } from "@/lib/xliff/sdlxliff";
import { parseTxlf } from "@/lib/xliff/txlf";
import { parseSdlPackage } from "@/lib/xliff/sdl-package";
import { extractXlsxBuffer } from "@/lib/jobs/xlsx-extraction";
import { extractPptxBuffer } from "@/lib/jobs/pptx-extraction";
import { extractJsonBuffer } from "@/lib/jobs/json-extraction";
import { getOrCreateDefaultTm } from "@/lib/tm/default-tm";
import { createHash } from "node:crypto";
import { generateJobReference } from "@/lib/jobs/reference";
import { audit } from "@/lib/auth/audit";
import { extractImageBuffer, saveImagePages, imagePagePaths, type ImageExtraction } from "@/lib/jobs/image-extraction";

const Schema = z.object({
  source_lang: z.string().min(2).max(10),
  target_lang: z.string().min(2).max(10),
  reference: z.string().max(64).optional(),
  assigned_to: z.string().uuid().optional().or(z.literal("")),
  deadline: z.string().optional(),
  project_id: z.string().uuid().optional().or(z.literal("")),
  qa_enabled: z.string().optional(),
  third_party_ai_allowed: z.string().optional(),
  submission_id: z.string().uuid().optional(),
});

const STORAGE_BUCKET = "cat-source-files";

async function findJobBySubmission(submissionId: string): Promise<string | null> {
  const service = await getServiceClient();
  const { data } = await service
    .from("jobs")
    .select("id")
    .eq("meta->>submission_id", submissionId)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

export async function createJobFromUploadAction(formData: FormData): Promise<void> {
  const me = await requireRole(["admin", "pm"]);

  const parsed = Schema.safeParse({
    source_lang: formData.get("source_lang"),
    target_lang: formData.get("target_lang"),
    reference: formData.get("reference") || undefined,
    assigned_to: formData.get("assigned_to") || undefined,
    deadline: formData.get("deadline") || undefined,
    project_id: formData.get("project_id") || undefined,
    qa_enabled: formData.get("qa_enabled") || undefined,
    third_party_ai_allowed: formData.get("third_party_ai_allowed") || undefined,
    submission_id: formData.get("submission_id") || undefined,
  });
  if (!parsed.success) {
    redirect(`/pm/jobs/new?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "Invalid input")}`);
  }
  const { source_lang, target_lang, reference: refOverride, assigned_to, deadline, project_id } = parsed.data!;
  const submissionId = parsed.data!.submission_id ?? null;
  const qaEnabled = parsed.data!.qa_enabled === "1";
  const thirdPartyAiAllowed = parsed.data!.third_party_ai_allowed === "1";
  if (source_lang === target_lang) {
    redirect(`/pm/jobs/new?error=${encodeURIComponent("Source and target languages must differ.")}`);
  }

  // A resubmit of the same rendered form (double click, browser retry,
  // refresh) must not create a second job. If this form already produced a
  // job, open it instead of reading the file again.
  if (submissionId) {
    const existing = await findJobBySubmission(submissionId);
    if (existing) redirect(`/pm/jobs/${existing}?created=1&duplicate=1`);
  }

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    redirect(`/pm/jobs/new?error=${encodeURIComponent("Please attach a source file.")}`);
  }
  if (file!.size > 50 * 1024 * 1024) {
    redirect(`/pm/jobs/new?error=${encodeURIComponent("File too large. Max 50 MB.")}`);
  }

  const format = detectFormat(file!.name, file!.type) as SupportedFormat;
  if (format === "unknown") {
    redirect(`/pm/jobs/new?error=${encodeURIComponent(`Unsupported file format: ${file!.name}`)}`);
  }

  const buffer = Buffer.from(await file!.arrayBuffer());

  // XLIFF is bilingual — segments come from <trans-unit>, no SBD needed.
  // Pre-existing target text is preserved on the segment with status='draft'
  // (or 'translated' if the XLIFF marked it final/translated/approved).
  let segments: Segment[];
  let preTargets: Map<number, { text: string; status: "draft" | "translated" }> | null = null;
  let segmentTags: Map<number, unknown[]> | null = null;
  let segmentLocations: Map<number, unknown> | null = null;
  let imageExtraction: ImageExtraction | null = null;
  let actualSourceLang = source_lang;
  let actualTargetLang = target_lang;
  if (format === "xliff" || format === "sdlxliff" || format === "sdlppx" || format === "txlf") {
    let allUnits: import("@/lib/xliff/parse").XliffUnit[];
    try {
      if (format === "sdlppx") {
        const pkg = await parseSdlPackage(buffer);
        allUnits = pkg.all_units;
        if (pkg.source_lang) actualSourceLang = pkg.source_lang;
        if (pkg.target_lang) actualTargetLang = pkg.target_lang;
      } else if (format === "txlf") {
        const parsed = parseTxlf(buffer);
        allUnits = parsed.units;
        if (parsed.source_lang) actualSourceLang = parsed.source_lang;
        if (parsed.target_lang) actualTargetLang = parsed.target_lang;
      } else if (format === "sdlxliff") {
        const parsed = parseSdlXliff(buffer);
        allUnits = parsed.units;
        if (parsed.source_lang) actualSourceLang = parsed.source_lang;
        if (parsed.target_lang) actualTargetLang = parsed.target_lang;
      } else {
        const parsed = parseXliff(buffer);
        allUnits = parsed.units;
        if (parsed.source_lang) actualSourceLang = parsed.source_lang;
        if (parsed.target_lang) actualTargetLang = parsed.target_lang;
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Parse failed";
      redirect(`/pm/jobs/new?error=${encodeURIComponent(msg)}`);
    }
    if (actualSourceLang === actualTargetLang) {
      redirect(`/pm/jobs/new?error=${encodeURIComponent("Source and target languages are identical.")}`);
    }
    if (allUnits!.length === 0) {
      redirect(`/pm/jobs/new?error=${encodeURIComponent("File contained no translatable units.")}`);
    }
    segments = [];
    preTargets = new Map();
    segmentTags = new Map();
    allUnits!.forEach((u, i) => {
      const seq = i + 1;
      const norm = u.source_text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
      segments.push({
        seq,
        source_text: u.source_text.trim(),
        source_hash: createHash("sha256").update(norm).digest("hex"),
        word_count: u.source_text.trim().split(/\s+/).filter(Boolean).length,
      });
      if (u.target_text && u.target_text.trim()) {
        const isFinal = u.approved === true || u.state === "translated" || u.state === "final";
        preTargets!.set(seq, { text: u.target_text.trim(), status: isFinal ? "translated" : "draft" });
      }
      if (u.source_tags && u.source_tags.length > 0) segmentTags!.set(seq, u.source_tags as unknown[]);
    });
  } else if (format === "image") {
    // Image / scanned PDF path: OCR on the self-hosted Cethos service, one
    // segment per text region, position kept in meta.location.
    try {
      imageExtraction = await extractImageBuffer(buffer);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "OCR failed";
      redirect(`/pm/jobs/new?error=${encodeURIComponent(msg)}`);
    }
    if (!imageExtraction || imageExtraction.segments.length === 0) {
      redirect(`/pm/jobs/new?error=${encodeURIComponent("No readable text was found in the image.")}`);
    }
    segments = imageExtraction!.segments;
    segmentLocations = new Map(imageExtraction!.locations);
  } else if (format === "docx" || format === "html") {
    // Tag-preserving path. Each paragraph (including table cells, list
    // items, headings) becomes one segment carrying its inline-tag inventory.
    let paragraphs;
    try {
      paragraphs = await extractParagraphsWithTags(buffer, format);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not read file";
      redirect(`/pm/jobs/new?error=${encodeURIComponent(`Extraction failed: ${msg}`)}`);
    }
    if (!paragraphs || paragraphs.length === 0) {
      redirect(`/pm/jobs/new?error=${encodeURIComponent("No translatable text found in the file.")}`);
    }
    segments = [];
    segmentTags = new Map();
    paragraphs!.forEach((p, i) => {
      const seq = i + 1;
      const text = p.plain_text;
      const norm = text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
      segments.push({
        seq,
        source_text: text,
        source_hash: createHash("sha256").update(norm).digest("hex"),
        word_count: text.split(/\s+/).filter(Boolean).length,
      });
      if (p.tags.length > 0) segmentTags!.set(seq, p.tags as unknown[]);
    });
  } else if (format === "xlsx") {
    let strings;
    try {
      strings = await extractXlsxBuffer(buffer);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not read spreadsheet";
      redirect(`/pm/jobs/new?error=${encodeURIComponent(`Extraction failed: ${msg}`)}`);
    }
    if (!strings || strings.length === 0) {
      redirect(`/pm/jobs/new?error=${encodeURIComponent("No translatable strings in the spreadsheet.")}`);
    }
    segments = [];
    segmentTags = new Map();
    segmentLocations = new Map();
    strings!.forEach((s, i) => {
      const seq = i + 1;
      const text = s.plain_text;
      const norm = text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
      segments.push({
        seq,
        source_text: text,
        source_hash: createHash("sha256").update(norm).digest("hex"),
        word_count: text.split(/\s+/).filter(Boolean).length,
      });
      if (s.tags.length > 0) segmentTags!.set(seq, s.tags as unknown[]);
      segmentLocations!.set(seq, s.location);
    });
  } else if (format === "pptx") {
    let paragraphs;
    try {
      paragraphs = await extractPptxBuffer(buffer);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not read presentation";
      redirect(`/pm/jobs/new?error=${encodeURIComponent(`Extraction failed: ${msg}`)}`);
    }
    if (!paragraphs || paragraphs.length === 0) {
      redirect(`/pm/jobs/new?error=${encodeURIComponent("No translatable text in the presentation.")}`);
    }
    segments = [];
    segmentTags = new Map();
    segmentLocations = new Map();
    paragraphs!.forEach((p, i) => {
      const seq = i + 1;
      const text = p.plain_text;
      const norm = text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
      segments.push({
        seq,
        source_text: text,
        source_hash: createHash("sha256").update(norm).digest("hex"),
        word_count: text.split(/\s+/).filter(Boolean).length,
      });
      if (p.tags.length > 0) segmentTags!.set(seq, p.tags as unknown[]);
      segmentLocations!.set(seq, p.location);
    });
  } else if (format === "json") {
    let strings;
    try {
      strings = extractJsonBuffer(buffer);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not parse JSON";
      redirect(`/pm/jobs/new?error=${encodeURIComponent(`Extraction failed: ${msg}`)}`);
    }
    if (!strings || strings.length === 0) {
      redirect(`/pm/jobs/new?error=${encodeURIComponent("No translatable strings in the JSON file.")}`);
    }
    segments = [];
    segmentLocations = new Map();
    strings!.forEach((s, i) => {
      const seq = i + 1;
      const text = s.plain_text;
      const norm = text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
      segments.push({
        seq,
        source_text: text,
        source_hash: createHash("sha256").update(norm).digest("hex"),
        word_count: text.split(/\s+/).filter(Boolean).length,
      });
      segmentLocations!.set(seq, s.location);
    });
  } else {
    let plain: string;
    try {
      plain = await extractText(buffer, format);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not read file";
      redirect(`/pm/jobs/new?error=${encodeURIComponent(`Extraction failed: ${msg}`)}`);
    }
    segments = segmentText(plain!);
    if (segments.length === 0) {
      redirect(`/pm/jobs/new?error=${encodeURIComponent("No translatable text found in the file.")}`);
    }
  }
  const wordTotal = totalWords(segments);

  // Server-side Supabase (acts as user) — but storage uploads + cross-table inserts
  // need service role to bypass per-job RLS bootstrap. Use service role for the write.
  const service = await getServiceClient();
  const supabase = await getServerClient();

  // If a project was specified, validate it: PM must be able to manage it,
  // and if the project has a vendor pool, the assigned translator must be in it.
  let resolvedProjectId: string | null = null;
  if (project_id) {
    if (me.role !== "admin") {
      const { data: canManage } = await service.rpc("can_manage_project", { p_project_id: project_id });
      if (!canManage) {
        redirect(`/pm/jobs/new?error=${encodeURIComponent("You don't have access to that project.")}`);
      }
    }
    if (assigned_to) {
      const { count: poolSize } = await service
        .from("project_vendors")
        .select("*", { count: "exact", head: true })
        .eq("project_id", project_id);
      if ((poolSize ?? 0) > 0) {
        const { data: inPool } = await service
          .from("project_vendors")
          .select("vendor_id")
          .eq("project_id", project_id)
          .eq("vendor_id", assigned_to)
          .maybeSingle();
        if (!inPool) {
          redirect(`/pm/jobs/new?project=${project_id}&error=${encodeURIComponent("Selected translator isn't in the project's vendor pool.")}`);
        }
      }
    }
    resolvedProjectId = project_id;
  }

  // 1) Create job row first to get a job_id for the storage path.
  const reference = (refOverride && refOverride.trim()) || generateJobReference();
  const jobInsert = {
    reference,
    source: "manual",
    source_lang: actualSourceLang,
    target_lang: actualTargetLang,
    status: assigned_to ? "assigned" : "draft",
    source_filename: file!.name,
    source_format: format,
    word_count: wordTotal,
    segment_count: segments.length,
    created_by: me.id,
    assigned_to: assigned_to || null,
    deadline: deadline || null,
    project_id: resolvedProjectId,
    qa_enabled: qaEnabled,
    third_party_ai_allowed: thirdPartyAiAllowed,
    meta: submissionId ? { submission_id: submissionId } : {},
  };
  const { data: job, error: jobErr } = await service
    .from("jobs")
    .insert(jobInsert)
    .select("id, reference")
    .single();
  if (jobErr || !job) {
    // 23505 on jobs_submission_id_key: a parallel request for the same form
    // won the race. Open the job it created rather than reporting an error.
    if (jobErr?.code === "23505" && submissionId) {
      const existing = await findJobBySubmission(submissionId);
      if (existing) redirect(`/pm/jobs/${existing}?created=1&duplicate=1`);
    }
    redirect(`/pm/jobs/new?error=${encodeURIComponent(jobErr?.message ?? "Failed to create job")}`);
  }

  const jobId = job!.id;
  const storagePath = `jobs/${jobId}/source/${file!.name}`;

  // 2) Upload original file.
  const { error: uploadErr } = await service.storage
    .from(STORAGE_BUCKET)
    .upload(storagePath, buffer, {
      contentType: resolveContentType(file!.name, file!.type),
      upsert: false,
    });
  if (uploadErr) {
    await service.from("jobs").delete().eq("id", jobId);
    redirect(`/pm/jobs/new?error=${encodeURIComponent(`Upload failed: ${uploadErr.message}`)}`);
  }
  await service.from("jobs").update({ source_storage_path: storagePath }).eq("id", jobId);

  if (imageExtraction) {
    try {
      await saveImagePages(service, jobId, imageExtraction);
    } catch (e) {
      await service.storage.from(STORAGE_BUCKET).remove([storagePath, ...imagePagePaths(jobId, imageExtraction)]);
      await service.from("jobs").delete().eq("id", jobId);
      const msg = e instanceof Error ? e.message : "Could not store page images";
      redirect(`/pm/jobs/new?error=${encodeURIComponent(msg)}`);
    }
  }

  // 3) Bulk insert segments. For XLIFF, also populate pre-existing target text.
  //    For docx/xlsx/pptx/json, attach tag inventory + location into meta so
  //    the round-trip exporters can find the matching slot.
  const rows = segments.map((s) => {
    const pre = preTargets?.get(s.seq);
    const tags = segmentTags?.get(s.seq);
    const location = segmentLocations?.get(s.seq);
    const meta: Record<string, unknown> = {};
    if (tags) meta.tags = tags;
    if (location) meta.location = location;
    return {
      job_id: jobId,
      seq: s.seq,
      source_text: s.source_text,
      source_hash: s.source_hash,
      word_count: s.word_count,
      target_text: pre?.text ?? "",
      status: pre?.status ?? "untranslated",
      meta,
    };
  });
  // Chunk inserts — Postgres has a parameter limit per statement.
  const CHUNK = 500;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const { error: segErr } = await service.from("segments").insert(slice);
    if (segErr) {
      await service.from("segments").delete().eq("job_id", jobId);
      await service.storage
        .from(STORAGE_BUCKET)
        .remove([storagePath, ...(imageExtraction ? imagePagePaths(jobId, imageExtraction) : [])]);
      await service.from("jobs").delete().eq("id", jobId);
      redirect(`/pm/jobs/new?error=${encodeURIComponent(`Segmentation insert failed: ${segErr.message}`)}`);
    }
  }

  // 4) Auto-attach the default TM for this language pair so confirmed
  //    segments accumulate into a leverageable corpus across jobs. Failure
  //    to create/attach is non-fatal — the job still works.
  try {
    const defaultTmId = await getOrCreateDefaultTm({
      source_lang: actualSourceLang,
      target_lang: actualTargetLang,
      created_by: me.id,
    });
    if (defaultTmId) {
      await service.from("job_resources").insert({
        job_id: jobId,
        resource_type: "tm",
        resource_id: defaultTmId,
        priority: 1000,
      });
    }
  } catch (e) {
    console.error(
      `[createJobFromUploadAction] default TM attach failed (${actualSourceLang}->${actualTargetLang}):`,
      e instanceof Error ? e.message : String(e),
    );
  }

  const h = await headers();
  await audit({
    category: "job",
    action: "job_created_manual",
    actorId: me.id,
    actorEmail: me.email,
    targetType: "job",
    targetId: jobId,
    ip: h.get("x-forwarded-for")?.split(",")[0].trim() || null,
    userAgent: h.get("user-agent") ?? null,
    meta: {
      reference,
      source_lang,
      target_lang,
      filename: file!.name,
      format,
      segments: segments.length,
      words: wordTotal,
      assigned_to: assigned_to || null,
    },
  });

  // Touch supabase server client to prevent unused-warning during build.
  void supabase;

  redirect(`/pm/jobs/${jobId}?created=1`);
}
