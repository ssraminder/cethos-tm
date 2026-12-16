"use client";

import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { saveSegmentAction, getMtAction } from "./actions";
import { setFieldExcludedAction } from "./image-actions";
import type { TmMatch } from "@/lib/tm/match";
import type { TermHit } from "@/lib/termbase/hits";
import type { MtSuggestion } from "@/lib/mt";
import { checkTags, hasTags, placeTags, type TagKinds } from "@/lib/jobs/tags";
import { TM_INSERT_EVENT } from "./RightAside";
import { MigrationPanel, RowComments, type RowCommentView, type RowMigration } from "./RowExtras";

interface Segment {
  id: string;
  seq: number;
  source_text: string;
  target_text: string;
  status: "untranslated" | "draft" | "translated" | "reviewed" | "locked";
  word_count: number;
  /** Which of the source's tags open, close or stand alone. */
  tag_kinds?: TagKinds;
  target_origin?:
    | "human"
    | "mt"
    | "mt_edited"
    | "tm"
    | "tm_edited"
    | "copied_source"
    | "prepared"
    | "prepared_edited"
    | null;
}

type Origin = NonNullable<Segment["target_origin"]>;

const originBadge: Partial<
  Record<Origin, { label: string; className: string; title: string }>
> = {
  mt: {
    label: "MT",
    className: "bg-[color:var(--color-purple-500)] text-white",
    title: "Machine-translated, unedited",
  },
  mt_edited: {
    label: "MT edited",
    className: "bg-[color:var(--color-purple-100)] text-[color:var(--color-purple-700)] border border-[color:var(--color-purple-200)]",
    title: "Started from MT, then edited by translator",
  },
  tm: {
    label: "TM",
    className: "bg-[color:var(--color-emerald-500)] text-white",
    title: "Inserted from TM, unedited",
  },
  tm_edited: {
    label: "TM edited",
    className: "bg-[color:var(--color-emerald-100)] text-[color:var(--color-emerald-700)] border border-[color:var(--color-emerald-200)]",
    title: "Started from TM, then edited by translator",
  },
  copied_source: {
    label: "copied source",
    className: "bg-[color:var(--color-slate-200)] text-[color:var(--color-slate-700)]",
    title: "Source copied verbatim into target",
  },
  prepared: {
    label: "Prepared draft",
    className: "bg-[color:var(--color-amber-100)] text-[color:var(--color-amber-800)]",
    title: "Prepared for you to check. It is not final until you confirm it.",
  },
  prepared_edited: {
    label: "Draft, edited",
    className: "bg-[color:var(--color-slate-100)] text-[color:var(--color-slate-700)]",
    title: "Started from a prepared draft, then edited",
  },
};

const statusStyle: Record<Segment["status"], { dot: string; label: string }> = {
  untranslated: { dot: "bg-[color:var(--color-slate-300)]", label: "Open" },
  draft:        { dot: "bg-[color:var(--color-amber-500)]", label: "Draft" },
  translated:   { dot: "bg-[color:var(--color-emerald-500)]", label: "Translated" },
  reviewed:     { dot: "bg-[color:var(--color-emerald-600)]", label: "Reviewed" },
  locked:       { dot: "bg-[color:var(--color-slate-400)]", label: "Locked" },
};

/**
 * Big, glanceable per-segment status icon. The translated / reviewed
 * states show a check (single / double) inside a filled emerald circle —
 * doubles as a "this has been saved into the TM" indicator since every
 * confirm writes to the default TM. Tooltip spells it out for new
 * translators.
 */
function StatusIcon({
  status,
  pulse,
}: {
  status: Segment["status"];
  pulse: boolean;
}) {
  const tooltip: Record<Segment["status"], string> = {
    untranslated: "Open — not yet translated",
    draft: "Draft — typed but not confirmed",
    translated: "Confirmed · saved to translation memory",
    reviewed: "Reviewed · saved to translation memory",
    locked: "Locked",
  };
  const wrap = (inner: ReactNode, ring: string) => (
    <div
      className={[
        "w-6 h-6 rounded-full flex items-center justify-center transition",
        ring,
        pulse ? "ring-4 ring-[color:var(--color-emerald-300)]/60" : "",
      ].join(" ")}
      title={tooltip[status]}
      aria-label={tooltip[status]}
    >
      {inner}
    </div>
  );

  if (status === "translated") {
    return wrap(
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="20 6 9 17 4 12" />
      </svg>,
      "bg-[color:var(--color-emerald-500)]",
    );
  }
  if (status === "reviewed") {
    return wrap(
      // Double check
      <svg width="16" height="14" viewBox="0 0 24 18" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="2 11 8 17 14 5" />
        <polyline points="9 11 15 17 21 5" />
      </svg>,
      "bg-[color:var(--color-emerald-600)]",
    );
  }
  if (status === "draft") {
    return wrap(
      // Pencil / dot
      <svg width="12" height="12" viewBox="0 0 24 24" fill="white" stroke="white" strokeWidth="0">
        <circle cx="12" cy="12" r="4" />
      </svg>,
      "bg-[color:var(--color-amber-500)]",
    );
  }
  if (status === "locked") {
    return wrap(
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>,
      "bg-[color:var(--color-slate-400)]",
    );
  }
  // untranslated → empty ring
  return wrap(
    null,
    "border-2 border-[color:var(--color-slate-300)] bg-white",
  );
}

function matchBadgeStyle(score: number): string {
  if (score >= 1)    return "bg-[color:var(--color-emerald-500)] text-white";
  if (score >= 0.95) return "bg-[color:var(--color-lime-500)] text-white";
  if (score >= 0.75) return "bg-[color:var(--color-amber-500)] text-white";
  return "bg-[color:var(--color-slate-300)] text-[color:var(--color-slate-700)]";
}

export interface QaFindingDisplay {
  rule: string;
  severity: string;
  message: string;
}

export function SegmentRow({
  segment,
  readOnly,
  jobId,
  topMatch,
  termHits,
  highlightedSource,
  qaFindings,
  showMt,
  sourceLangCode,
  targetLangCode,
  sourceRtl,
  targetRtl,
  selected,
  onActivate,
  imageField,
  migration,
  comments,
}: {
  segment: Segment;
  readOnly: boolean;
  jobId: string;
  topMatch: TmMatch | null;
  termHits: TermHit[];
  highlightedSource: ReactNode;
  qaFindings: QaFindingDisplay[];
  /**
   * Whether the MT panel ("Get MT" button + suggestion box) is visible.
   * Hidden by default for translators; PMs/admins still see it. When MT is
   * needed for vendor-facing jobs, we'll prepopulate target_text directly
   * at job-creation time.
   */
  showMt: boolean;
  sourceLangCode: string;
  targetLangCode: string;
  sourceRtl: boolean;
  targetRtl: boolean;
  /** Selected from outside the row (image jobs: the region picked on the page). */
  selected?: boolean;
  /**
   * Called when this row becomes the focused/active segment (focus or click).
   * The wrapper uses this to drive the right pane's lookup.
   */
  onActivate?: (segment: { id: string; source_text: string }) => void;
  /**
   * Set for segments read from a scan (image jobs). `excluded` = marked as
   * background / not part of the document (watermark, microprint, security
   * print): not translated, skipped by QA, left out of the certified copy.
   */
  imageField?: { excluded: boolean } | null;
  /** Set for rows of a migration package: the paper text and what the check found. */
  migration?: RowMigration | null;
  /** Row comments; undefined hides them. */
  comments?: RowCommentView[];
}) {
  const router = useRouter();
  const [bgPending, startBg] = useTransition();
  const excluded = !!imageField?.excluded;
  function toggleBackground() {
    startBg(async () => {
      setError(null);
      const res = await setFieldExcludedAction({ segment_id: segment.id, excluded: !excluded });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.refresh();
    });
  }
  const [target, setTarget] = useState(segment.target_text);
  const [status, setStatus] = useState(segment.status);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [active, setActive] = useState(false);
  const [mt, setMt] = useState<MtSuggestion | null>(null);
  const [mtLoading, setMtLoading] = useState(false);
  // Provenance of the current target_text. Updates as the translator
  // pastes from MT / TM / Copy source, and flips to *_edited / human
  // when they diverge from the inserted text. Persisted on save.
  const [origin, setOrigin] = useState<Origin | null>(
    segment.target_origin ?? null,
  );
  // The text we last "set" from a machine source (MT/TM/copy). When the
  // textarea content matches this, origin stays as the machine value.
  // When it differs, origin flips to *_edited (or 'human').
  const [pristine, setPristine] = useState<{
    text: string;
    origin: Origin;
  } | null>(null);

  // The stored row changed from outside this box (Fix tags, a QA fix, a
  // refresh): show it, unless something is being typed here.
  const [stored, setStored] = useState({ text: segment.target_text, status: segment.status });
  if (stored.text !== segment.target_text || stored.status !== segment.status) {
    if (target.trim() === stored.text.trim() && !isPending) {
      setTarget(segment.target_text);
      setStatus(segment.status);
    }
    setStored({ text: segment.target_text, status: segment.status });
  }

  const tagProblem = useMemo(
    () => (excluded ? null : checkTags(segment.source_text, target, segment.tag_kinds)),
    [excluded, segment.source_text, segment.tag_kinds, target],
  );
  /** Text from a memory or an engine rarely brings this row's tags; give it them. */
  const withTags = (text: string) => placeTags(segment.source_text, text, segment.tag_kinds).text;

  function deriveOriginAfterEdit(value: string): Origin {
    if (pristine && value === pristine.text) return pristine.origin;
    if (value === segment.target_text && segment.target_origin) return segment.target_origin;
    if (origin === "prepared" || origin === "prepared_edited") return "prepared_edited";
    if (origin === "mt" || origin === "mt_edited") return "mt_edited";
    if (origin === "tm" || origin === "tm_edited") return "tm_edited";
    return "human";
  }

  function submit(formData: FormData) {
    startTransition(async () => {
      setError(null);
      const res = await saveSegmentAction(formData);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setSavedAt(new Date().toLocaleTimeString());
      const wantConfirm = formData.get("confirm");
      const trimmed = res.target;
      // Confirming puts tags in place where that is certain; show what was saved.
      if (trimmed !== String(formData.get("target_text") ?? "").trim()) setTarget(trimmed);
      setStatus(wantConfirm ? "translated" : trimmed ? "draft" : "untranslated");
    });
  }

  // Build a FormData for the form submit including current origin. The
  // <form action> path doesn't go through this — it builds its own
  // FormData from inputs — so the textarea form has a hidden `origin`
  // input synced to state.

  function copySourceToTarget() {
    if (readOnly) return;
    setTarget(segment.source_text);
    setOrigin("copied_source");
    setPristine({ text: segment.source_text, origin: "copied_source" });
  }

  // Give the target the source's tags, each where it belongs. Only the tags
  // change. In an empty target they go in on their own, ready to type between.
  function putTags() {
    if (readOnly) return;
    if (!target.trim()) {
      setTarget((segment.source_text.match(/\{\d+\}/g) ?? []).join(""));
      return;
    }
    const next = withTags(target);
    setTarget(next);
    setOrigin(deriveOriginAfterEdit(next));
  }

  // Auto-insert a 100% TM match into the target if the target is empty.
  // The page-load topMatch is the top-scored exact match for this segment.
  // Only triggers when (a) score >= 1.0, (b) the textarea is currently
  // empty, (c) the row isn't read-only. Fuzzy matches don't auto-insert —
  // they show in the bottom split panel and the translator clicks Insert.
  useEffect(() => {
    if (readOnly) return;
    if (!topMatch || topMatch.score < 1) return;
    if (target.trim().length > 0) return;
    const text = withTags(topMatch.target_text);
    setTarget(text);
    setOrigin("tm");
    setPristine({ text, origin: "tm" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for "insert this match" events from the right pane.
  // The bottom panel is decoupled from individual SegmentRow refs; it
  // dispatches a window CustomEvent with the active segment id + the
  // chosen match. We pick up only events that target our segment.
  useEffect(() => {
    function handler(e: Event) {
      const detail = (e as CustomEvent<{
        segmentId: string;
        match: TmMatch;
        andConfirm: boolean;
      }>).detail;
      if (!detail || detail.segmentId !== segment.id) return;
      insertMatch(detail.match, detail.andConfirm);
    }
    window.addEventListener(TM_INSERT_EVENT, handler as EventListener);
    return () => window.removeEventListener(TM_INSERT_EVENT, handler as EventListener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segment.id]);

  async function loadMt() {
    setMtLoading(true);
    const res = await getMtAction({ segment_id: segment.id });
    setMtLoading(false);
    if (res.ok) setMt(res.suggestion);
    else setError(res.error);
  }

  function insertText(source: string, from: "mt" | "tm", andConfirm: boolean) {
    const text = withTags(source);
    setTarget(text);
    setOrigin(from);
    setPristine({ text, origin: from });
    if (readOnly) return;
    const fd = new FormData();
    fd.append("segment_id", segment.id);
    fd.append("target_text", text);
    fd.append("origin", from);
    if (andConfirm) fd.append("confirm", "1");
    submit(fd);
  }
  const insertMt = (andConfirm = false) => { if (mt) insertText(mt.target_text, "mt", andConfirm); };
  const insertMatch = (m: TmMatch, andConfirm = false) => insertText(m.target_text, "tm", andConfirm);

  const meta = statusStyle[status];
  // Tags are checked live below the box, so a stored tag finding is not repeated.
  const otherFindings = qaFindings.filter((f) => !f.rule.startsWith("tag_"));

  return (
    <div
      data-seg-id={segment.id}
      className={[
        "grid grid-cols-[40px_36px_minmax(0,1fr)_minmax(0,1fr)] gap-3 px-3 py-3 border-b border-[color:var(--color-border-soft)] transition",
        active || selected ? "bg-[color:var(--color-bg-blue)]/40" : "bg-white hover:bg-[color:var(--color-slate-50)]",
        status === "translated" || status === "reviewed" ? "border-l-[3px] border-l-[color:var(--color-emerald-500)]" : "",
      ].join(" ")}
      onFocusCapture={() => {
        setActive(true);
        onActivate?.({ id: segment.id, source_text: segment.source_text });
      }}
      onBlurCapture={() => setActive(false)}
      onClick={() =>
        onActivate?.({ id: segment.id, source_text: segment.source_text })
      }
    >
      <div className="text-xs text-[color:var(--color-slate-400)] mono pt-1">{segment.seq}</div>
      <div className="flex flex-col items-center pt-0.5">
        <StatusIcon status={status} pulse={!!savedAt && status === "translated"} />
      </div>

      <div className="text-sm leading-relaxed mono whitespace-pre-wrap text-[color:var(--color-navy)]">
        <div
          dir={sourceRtl ? "rtl" : "ltr"}
          lang={sourceLangCode}
          className={sourceRtl ? "text-right" : ""}
        >
          {highlightedSource}
        </div>
        {termHits.length > 0 && (
          <ul className="mt-1.5 flex flex-wrap gap-1 font-sans">
            {termHits.slice(0, 5).map((h, i) => (
              <li
                key={`${h.concept_id}-${i}`}
                className={[
                  "text-[10px] px-1.5 py-0.5 rounded border",
                  h.target_status === "forbidden"
                    ? "border-[color:var(--color-rose-200)] bg-[color:var(--color-rose-50)] text-[color:var(--color-rose-600)]"
                    : "border-[color:var(--color-teal-100)] bg-[color:var(--color-teal-50)] text-[color:var(--color-teal-700)]",
                ].join(" ")}
                title={`${h.source_term} → ${h.target_term}`}
              >
                <span className="font-bold">{h.source_term}</span>
                {" → "}
                <span className={h.target_status === "forbidden" ? "line-through" : "font-semibold"}>{h.target_term}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-2 text-[10px] mt-1 font-sans">
          <span className="text-[color:var(--color-slate-400)]">{segment.word_count} {segment.word_count === 1 ? "word" : "words"}</span>
          {topMatch && !excluded && (
            <span className={`px-1.5 py-0.5 rounded font-bold ${matchBadgeStyle(topMatch.score)}`} title={`From ${topMatch.tm_name ?? "TM"} · ${topMatch.kind}`}>
              TM {Math.round(topMatch.score * 100)}%
            </span>
          )}
          {imageField && (readOnly ? excluded : true) && (
            <button
              type="button"
              onClick={toggleBackground}
              disabled={readOnly || bgPending}
              className={[
                "px-1.5 py-0.5 rounded font-semibold border",
                excluded
                  ? "border-[color:var(--color-slate-300)] bg-[color:var(--color-slate-100)] text-[color:var(--color-slate-700)]"
                  : "border-[color:var(--color-slate-200)] bg-white text-[color:var(--color-slate-600)] hover:bg-[color:var(--color-slate-50)]",
              ].join(" ")}
              title={
                excluded
                  ? "Marked as background: not translated and left out of the certified document. Click to translate it again."
                  : "Background text (watermark, microprint, security print): do not translate and leave it out of the certified document"
              }
            >
              {bgPending ? "…" : excluded ? "Background · not translated ↺" : "Background – do not translate"}
            </button>
          )}
          {!readOnly && showMt && (
            <button type="button" onClick={loadMt} className="text-[color:var(--color-purple-600)] hover:underline">
              {mtLoading ? "MT…" : mt ? "Re-run MT" : "Get MT"}
            </button>
          )}
        </div>

        {error && excluded && (
          <div className="mt-1 text-[10px] text-[color:var(--color-rose-600)] font-sans">{error}</div>
        )}

        {topMatch && !excluded && (
          <div className="mt-1.5 rounded border border-[color:var(--color-teal-100)] bg-[color:var(--color-teal-50)]/60 px-2 py-1 font-sans">
            <div className="text-[10px] text-[color:var(--color-slate-500)]">
              TM suggestion from {topMatch.tm_name ?? "TM"}
            </div>
            <div
              dir={targetRtl ? "rtl" : "ltr"}
              lang={targetLangCode}
              className={`text-xs mono text-[color:var(--color-navy)] ${targetRtl ? "text-right" : ""}`}
            >
              {topMatch.target_text}
            </div>
          </div>
        )}

        {showMt && mt && (
          <div className="mt-2 rounded border border-[color:var(--color-purple-100)] bg-[color:var(--color-purple-100)]/40 p-2 font-sans">
            <div className="flex items-center gap-2 mb-1">
              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[color:var(--color-purple-500)] text-white uppercase">{mt.engine}</span>
              <span className="text-[10px] text-[color:var(--color-slate-500)]">Machine translation</span>
            </div>
            <div
              dir={targetRtl ? "rtl" : "ltr"}
              lang={targetLangCode}
              className={`text-xs mono text-[color:var(--color-navy)] ${targetRtl ? "text-right" : ""}`}
            >
              {mt.target_text}
            </div>
            {mt.warning && <div className="text-[10px] text-[color:var(--color-amber-600)] mt-1 italic">{mt.warning}</div>}
            {!readOnly && (
              <div className="mt-1.5 flex gap-2">
                <button type="button" onClick={() => insertMt(false)} className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-white border border-[color:var(--color-slate-200)]">Insert</button>
                <button type="button" onClick={() => insertMt(true)} className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[color:var(--color-emerald-600)] text-white">Insert &amp; confirm</button>
              </div>
            )}
          </div>
        )}
      </div>

      <form action={submit} className="flex flex-col gap-2">
        {otherFindings.length > 0 && (
          <ul className="space-y-1">
            {otherFindings.slice(0, 3).map((f, i) => (
              <li key={`${f.rule}-${i}`} className={[
                "text-[11px] rounded border px-2 py-1 font-sans",
                f.severity === "critical" ? "border-[color:var(--color-rose-200)] bg-[color:var(--color-rose-50)] text-[color:var(--color-rose-600)]"
                  : f.severity === "major" ? "border-[color:var(--color-amber-100)] bg-[color:var(--color-amber-50)] text-[color:var(--color-amber-600)]"
                  : "border-[color:var(--color-slate-200)] bg-[color:var(--color-slate-50)] text-[color:var(--color-slate-600)]",
              ].join(" ")}>
                <span className="font-bold uppercase tracking-wide mr-1">{f.severity}</span>
                <span className="font-mono mr-1">{f.rule}</span>
                {f.message}
              </li>
            ))}
          </ul>
        )}
        <input type="hidden" name="segment_id" value={segment.id} />
        <input
          type="hidden"
          name="origin"
          // Empty = leave the stored origin alone (text that came with the file).
          value={target.trim().length === 0 ? "" : origin ?? ""}
        />
        <textarea
          name="target_text"
          value={target}
          onChange={(e) => {
            const v = e.target.value;
            setTarget(v);
            if (v.trim().length === 0) {
              setOrigin(null);
              setPristine(null);
            } else {
              setOrigin(deriveOriginAfterEdit(v));
            }
          }}
          disabled={readOnly || isPending || excluded}
          placeholder={readOnly ? "(read-only)" : "Type translation…"}
          rows={Math.max(2, Math.min(8, Math.ceil(segment.source_text.length / 60)))}
          dir={targetRtl ? "rtl" : "ltr"}
          lang={targetLangCode}
          className={[
            "w-full text-sm leading-relaxed mono rounded-md px-2 py-1.5 border resize-y",
            "border-[color:var(--color-slate-200)] focus:outline-none focus:border-[color:var(--color-teal)] focus:ring-[3px] focus:ring-[color:var(--color-teal)]/20",
            readOnly ? "bg-[color:var(--color-slate-50)] text-[color:var(--color-slate-500)]" : "bg-white",
            targetRtl ? "text-right" : "",
          ].join(" ")}
        />
        {tagProblem && (
          <div
            role="status"
            className={`text-[11px] rounded border px-2 py-1 font-sans flex items-start justify-between gap-2 ${tagProblem.severity === "critical"
              ? "border-[color:var(--color-rose-200)] bg-[color:var(--color-rose-50)] text-[color:var(--color-rose-600)]"
              : "border-[color:var(--color-amber-100)] bg-[color:var(--color-amber-50)] text-[color:var(--color-amber-800)]"}`}
          >
            <span><span className="font-bold">Tags:</span> {tagProblem.message}</span>
            {!readOnly && withTags(target) !== target && (
              <button type="button" onClick={putTags} disabled={isPending} className="shrink-0 font-bold underline">Fix tags</button>
            )}
          </div>
        )}
        {origin && originBadge[origin] && (
          <div className="flex items-center gap-1.5">
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${originBadge[origin]!.className}`}
              title={originBadge[origin]!.title}
            >
              {originBadge[origin]!.label}
            </span>
            {(origin === "mt" || origin === "copied_source") && status === "translated" && (
              <span className="text-[10px] text-[color:var(--color-amber-600)] italic font-sans">
                confirmed without edits
              </span>
            )}
          </div>
        )}
        {!readOnly && !excluded && (
          <div className="flex items-center justify-between gap-2">
            <div className="text-[10px] text-[color:var(--color-slate-400)]">
              {error && <span className="text-[color:var(--color-rose-600)]">{error}</span>}
              {!error && savedAt && status === "translated" && (
                <span className="text-[color:var(--color-emerald-700)] font-semibold">
                  ✓ Confirmed · saved to TM at {savedAt}
                </span>
              )}
              {!error && savedAt && status !== "translated" && <span>Saved {savedAt}</span>}
              {!error && !savedAt && isPending && <span>Saving…</span>}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={copySourceToTarget}
                disabled={isPending}
                className="px-2 py-1 text-xs font-semibold rounded border border-[color:var(--color-slate-200)] bg-white text-[color:var(--color-slate-700)] hover:bg-[color:var(--color-slate-50)]"
                title="Copy the source text into the target cell verbatim — useful for brand names, numbers, code"
              >
                Copy source
              </button>
              {hasTags(segment.source_text) && !target.trim() && (
                <button
                  type="button"
                  onClick={putTags}
                  disabled={isPending}
                  className="px-2 py-1 text-xs font-semibold rounded border border-[color:var(--color-teal-200)] bg-[color:var(--color-bg-blue)] text-[color:var(--color-teal-700)] hover:bg-[color:var(--color-teal-100)]"
                  title="Put the source's tags into the empty translation, ready to type between"
                >
                  Copy tags
                </button>
              )}
              {topMatch && (
                <button
                  type="button"
                  onClick={() => insertMatch(topMatch, topMatch.score >= 1)}
                  className="px-2 py-1 text-xs font-semibold rounded bg-[color:var(--color-bg-blue)] text-[color:var(--color-teal-700)] hover:bg-[color:var(--color-teal-100)]"
                  title={topMatch.score >= 1 ? "Insert exact match and confirm" : "Insert top match"}
                >
                  Use TM {Math.round(topMatch.score * 100)}%
                </button>
              )}
              <button
                type="submit"
                disabled={isPending}
                className="px-2 py-1 text-xs font-semibold rounded border border-[color:var(--color-slate-200)] bg-white hover:bg-[color:var(--color-slate-50)]"
              >
                Save
              </button>
              <button
                type="submit"
                name="confirm"
                value="1"
                disabled={isPending || !target.trim()}
                className="px-2 py-1 text-xs font-semibold rounded bg-[color:var(--color-emerald-600)] text-white hover:bg-[color:var(--color-emerald-700)] disabled:opacity-40"
              >
                Confirm ✓
              </button>
            </div>
          </div>
        )}
        {comments && <RowComments segmentId={segment.id} comments={comments} />}
      </form>
      {migration && (
        <div className="col-start-3 col-span-2 min-w-0">
          <MigrationPanel m={migration} current={target} targetLang={targetLangCode} targetRtl={targetRtl} />
        </div>
      )}
    </div>
  );
}
