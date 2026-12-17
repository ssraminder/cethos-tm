/**
 * Prepared drafts for the rows the validated translation does not settle:
 * changed English, new electronic text, or wording that is not in the
 * reference. Claude suggests the text and says why; every suggestion is
 * checked here and saved as an unconfirmed draft for a linguist.
 *
 * Nothing is sent unless third-party AI is on for both the package and the
 * file, and every request is audited. The reason a linguist reads describes
 * the wording only; it never says how the draft was made.
 */
import Anthropic from "@anthropic-ai/sdk";
import { getServiceClient } from "@/lib/supabase/server";
import { readAll } from "@/lib/supabase/read-all";
import { auditThirdPartyAiCall, isThirdPartyAiAllowed, THIRD_PARTY_AI_OFF_MESSAGE } from "@/lib/ai-policy";
import { recordSegmentEdit, type EditActor } from "@/lib/jobs/edit-access";
import { getPackage, loadReferences, needsDraft, packageJobs, refreshConsistency, type MigrationRow, type PairingNames } from "./packages";
import { norm, plain, sameTags } from "./text";

const MODEL = "claude-opus-5-5";
const MAX_OUTPUT_TOKENS = 16_000;
export const DRAFT_BATCH = 15;

export interface DraftItem {
  id: number;
  source: string;
  current: string;
  paper_english: string;
  validated_translation: string;
  tracked_changes: string;
  situation: string;
}
export interface DraftAnswer { id: number; target: string; reason: string; question: string }
export interface DraftContext {
  sourceLang: string; targetLang: string; instructions: string;
  /** The validated documents for this file, for wording and terms. */
  reference: string;
}
/** Swapped for a fixed one in tests, so no test needs a key or sends text out. */
export type DraftClient = (ctx: DraftContext, items: DraftItem[]) => Promise<DraftAnswer[]>;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["rows"],
  properties: {
    rows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "target", "reason", "question"],
        properties: {
          id: { type: "integer" },
          target: { type: "string" },
          reason: { type: "string" },
          question: { type: "string" },
        },
      },
    },
  },
} as const;

function systemPrompt(ctx: DraftContext): string {
  return `You prepare draft translations for the electronic version of a patient questionnaire, ${ctx.sourceLang} to ${ctx.targetLang}. A validated paper translation exists and has been tested with patients, so staying word for word with it matters more than style. A linguist checks every draft.

# How to decide each row
- The validated translation is the authority. Reuse its exact wording, terms, level of formality and punctuation, even where you would phrase it differently.
- Where the electronic English differs from the paper English, change only the words that correspond to the difference (for example "circle" or "mark" becoming "select" or "tap"). Keep everything else identical.
- Text that is new in the electronic version is translated in the same register, using the terms of the validated documents.
- If the current translation is already right, return it unchanged.
- Do not correct mistakes in the validated translation or in the English. Follow them and describe the problem in "question".
- Do not harmonise grammatical gender, number or formality beyond what the validated documents do.

# Tags and fixed text
- {1}, {2} and so on stand for formatting tags. Every tag in the source appears exactly once in the target, around the same words. Never add, drop or renumber one. Markers such as {t3} in the current translation are wrong and must not be returned.
- Keep numbers, product names, instrument names, version lines and copyright lines as the validated documents write them.

# What to return
For every row id you are given:
- target: the full translation of the row.
- reason: one short, plain English sentence for the linguist, saying what the wording is based on or what was changed, such as: Changed "circle" to "select"; the rest follows the validated translation. Talk about the wording only, not about who or what prepared it.
- question: something only the project manager or client can answer, or an empty string.
${ctx.instructions ? `\n# Instructions for this project\n${ctx.instructions}\n` : ""}
# Validated documents
${ctx.reference || "(none supplied)"}`;
}

export const claudeDraftClient: DraftClient = async (ctx, items) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("Drafting is not set up on this server (no ANTHROPIC_API_KEY). Ask an admin.");
  const client = new Anthropic({ apiKey });
  const body = {
    model: MODEL,
    max_tokens: MAX_OUTPUT_TOKENS,
    // If the model declines a batch, the same request is retried on a fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    system: [{ type: "text", text: systemPrompt(ctx), cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: `Prepare these ${items.length} rows.\n\n${JSON.stringify(items, null, 1)}` }],
  };
  // "fallbacks" is newer than this SDK's types; the SDK passes it through.
  const res = await client.beta.messages.create(body as unknown as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);
  if (res.stop_reason === "refusal") throw new Error("These rows were declined and have to be translated by hand.");
  if (res.stop_reason === "max_tokens") throw new Error("The answer was cut short. Try again.");
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  return (JSON.parse(text) as { rows: DraftAnswer[] }).rows;
};

/** Stand-in used on a developer's machine and in tests. Never active in production. */
const mockDraftClient: DraftClient = async (_ctx, items) =>
  items.map((it) => {
    const tags = it.source.match(/\{\d+\}/g) ?? [];
    const base = plain(it.validated_translation) || plain(it.current) || `[draft] ${plain(it.source)}`;
    return { id: it.id, target: tags.length ? `${tags[0]}${base}${tags.slice(1).join("")}` : base, reason: "Follows the validated translation.", question: "" };
  });

function pickClient(): DraftClient {
  if (process.env.NODE_ENV !== "production" && process.env.MIGRATION_DRAFT_MOCK === "1") return mockDraftClient;
  return claudeDraftClient;
}

const DIGITS = /\p{Nd}/gu;
/** Numbers as plain 0-9, whatever script they are written in. */
function numbers(s: string): string[] {
  const ascii = norm(s).replace(DIGITS, (d) => {
    const cp = d.codePointAt(0)!;
    for (let z = cp; z > cp - 10; z--) if (!/\p{Nd}/u.test(String.fromCodePoint(z - 1))) return String(cp - z);
    return String((cp - 0x30) % 10);
  });
  return (ascii.match(/\d+/g) ?? []).sort();
}

const MENTIONS = /\b(AI|A\.I\.|artificial|machine|LLM|Claude|Anthropic|GPT|language model|as a model|MT)\b/i;
const tidy = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 400);

/** Accept an answer only when it can go back into the file safely. */
export function checkDraft(source: string, a: DraftAnswer): { ok: true; target: string; note: string; question: string } | { ok: false; problem: string } {
  const target = a.target.trim();
  if (!target) return { ok: false, problem: "No draft could be prepared for this row; please translate it." };
  if (!sameTags(source, target)) return { ok: false, problem: "No usable draft for this row: the formatting tags did not match. Please translate it." };
  const reason = tidy(a.reason);
  const question = tidy(a.question);
  let note = !reason || MENTIONS.test(reason) ? "Prepared from the validated documents; please check the wording." : reason;
  if (numbers(source).join() !== numbers(target).join()) note += " The numbers differ from the English; please check them.";
  return { ok: true, target, note, question: MENTIONS.test(question) ? "" : question };
}

export interface DraftBatchResult { drafted: number; failed: number; remaining: number }

type Seg = { id: string; job_id: string; seq: number; source_text: string; target_text: string; target_origin: string | null; confirmed_by: string | null; status: string };
type Mig = MigrationRow & { job_id: string; paper_source: string; reference_text: string; tracked_changes: string; note: string; similarity: number | null };

/**
 * Draft the next batch of one file's rows. The page calls this until
 * `remaining` is 0, so a long package shows progress and can be stopped.
 */
export async function draftNextBatch(packageId: string, actor: EditActor, client: DraftClient = pickClient()): Promise<DraftBatchResult> {
  const sb = await getServiceClient();
  const pkg = await getPackage(packageId);
  if (!pkg) throw new Error("Package not found.");
  if (!pkg.compared_at) throw new Error("Compare the files first.");
  if (!pkg.third_party_ai_allowed) throw new Error(THIRD_PARTY_AI_OFF_MESSAGE);

  const mig = await readAll<Mig>((a, b) => sb.from("segment_migration")
    .select("segment_id, job_id, action, flags, drafted_at, prefill_text, paper_source, reference_text, tracked_changes, note, similarity")
    .eq("package_id", packageId).eq("action", "review").is("drafted_at", null).order("segment_id").range(a, b));
  const migById = new Map(mig.map((m) => [m.segment_id, m]));
  const jobs = await packageJobs(packageId);
  if (jobs.length === 0) return { drafted: 0, failed: 0, remaining: 0 };
  const segs = (await readAll<Seg>((a, b) => sb.from("segments")
    .select("id, job_id, seq, source_text, target_text, target_origin, confirmed_by, status")
    .in("job_id", jobs.map((j) => j.id)).order("job_id").order("seq").range(a, b)))
    .filter((s) => { const m = migById.get(s.id); return !!m && needsDraft(m, s); });
  if (segs.length === 0) { await refreshConsistency(packageId); return { drafted: 0, failed: 0, remaining: 0 }; }

  const jobId = segs[0].job_id;
  const job = jobs.find((j) => j.id === jobId)!;
  if (!(await isThirdPartyAiAllowed(jobId))) throw new Error(`${job.source_filename}: ${THIRD_PARTY_AI_OFF_MESSAGE}`);
  const batch = segs.filter((s) => s.job_id === jobId).slice(0, DRAFT_BATCH);

  const { data: jobRow } = await sb.from("jobs").select("meta").eq("id", jobId).single();
  const used = (jobRow?.meta as { migration?: PairingNames } | null)?.migration;
  const docs = (await loadReferences(packageId)).filter((d) => [...(used?.paper_source ?? []), ...(used?.paper_target ?? [])].includes(d.filename));
  const reference = docs.map((d) => `## ${d.kind === "paper_target" ? "Validated translation" : "Paper English"}\n${(d.lines ?? []).map((l) => l.t).join("\n")}`).join("\n\n");

  const items: DraftItem[] = batch.map((s, i) => {
    const m = migById.get(s.id)!;
    return {
      id: i + 1, source: s.source_text, current: s.target_text, paper_english: m.paper_source,
      validated_translation: m.reference_text, tracked_changes: m.tracked_changes, situation: m.note,
    };
  });

  await auditThirdPartyAiCall({
    jobId, provider: "anthropic", purpose: "migration_draft", actorId: actor.id, actorEmail: actor.email ?? null,
    meta: { package_id: packageId, model: MODEL, rows: items.length },
  });
  const answers = new Map((await client({
    sourceLang: pkg.source_lang, targetLang: pkg.target_lang, instructions: pkg.instructions, reference,
  }, items)).map((a) => [a.id, a]));

  let drafted = 0;
  let failed = 0;
  for (const [i, s] of batch.entries()) {
    const m = migById.get(s.id)!;
    const a = answers.get(i + 1);
    const res = a ? checkDraft(s.source_text, a) : { ok: false as const, problem: "No draft could be prepared for this row; please translate it." };
    const now = new Date().toISOString();
    if (!res.ok) {
      failed += 1;
      await sb.from("segment_migration").update({
        drafted_at: now, note: `${m.note} ${res.problem}`.trim(), flags: [...new Set([...m.flags, ...(s.target_text.trim() ? [] : ["needs_translation"])])], updated_at: now,
      }).eq("segment_id", s.id);
      continue;
    }
    // Written only if nobody touched the row while the draft was being prepared.
    const { data: saved, error } = await sb.from("segments")
      .update({ target_text: res.target, status: "draft", target_origin: "prepared" })
      .eq("id", s.id).eq("target_text", s.target_text).is("confirmed_by", null).select("id");
    if (error) throw new Error(error.message);
    if (!saved?.length) continue;
    const flags = m.flags.filter((f) => f !== "needs_translation" && f !== "tags").concat(res.question ? ["query"] : []);
    await sb.from("segment_migration").update({
      drafted_at: now, draft_text: res.target, flags: [...new Set(flags)], updated_at: now,
      note: [res.note, res.question ? `Question for the project manager: ${res.question}` : ""].filter(Boolean).join(" "),
    }).eq("segment_id", s.id);
    if (res.target !== s.target_text) {
      await recordSegmentEdit({
        me: actor, jobId, jobStatus: job.status, segmentId: s.id, seq: s.seq, action: "prepare", asStaff: false,
        before: { target_text: s.target_text, status: s.status }, after: { target_text: res.target, status: "draft" },
      });
    }
    drafted += 1;
  }
  const remaining = segs.length - batch.length;
  if (remaining === 0) await refreshConsistency(packageId);
  return { drafted, failed, remaining };
}
