"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PreviewPart, TxlfPreviewModel } from "@/lib/ecoa/txlf-preview";
import { graphemeLength, wordDiff } from "@/lib/ecoa/word-diff";

/**
 * Left pane of the editor for GlobalLink .txlf jobs (eCOA screens): every
 * field of the original screen file, source and target side by side, with
 * the segments filled in. The target column follows what the translator
 * types. Focusing a row highlights its text here; clicking text here selects
 * its row.
 *
 * Three views: side by side; Changes (the target compared word by word with
 * the text GlobalLink sent in the file); Phone (the target alone at phone
 * width). Fields whose target is much longer than the source are flagged in
 * every view, as a hint to check them on the device.
 *
 * The field HTML comes from the client's file, so it is rebuilt through a
 * whitelist (formatting tags only, no attributes) before it is shown.
 */

export interface PreviewSegment {
  id: string;
  seq: number;
  source: string;
  target: string;
  status: string;
  /** Display HTML for each {N} inline-tag placeholder. */
  tags: Record<number, string>;
}

const ALLOWED = new Set([
  "p", "br", "b", "strong", "i", "em", "u", "s", "sub", "sup", "span", "div",
  "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "mark",
  "table", "thead", "tbody", "tr", "td", "th", "del", "ins",
]);
const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "template", "noscript", "svg", "math"]);

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Rebuild HTML keeping only formatting tags; only <mark> keeps its data-* attributes. */
function sanitize(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const out = document.createElement("div");
  const copy = (from: Node, to: Node) => {
    from.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        to.appendChild(document.createTextNode(n.textContent ?? ""));
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const el = n as Element;
      const tag = el.tagName.toLowerCase();
      if (DROP_WITH_CONTENT.has(tag)) return;
      if (!ALLOWED.has(tag)) {
        copy(el, to);
        return;
      }
      const clean = document.createElement(tag);
      if (tag === "mark") {
        for (const a of ["data-seq", "data-state"]) {
          const v = el.getAttribute(a);
          if (v !== null) clean.setAttribute(a, v);
        }
      }
      to.appendChild(clean);
      copy(el, clean);
    });
  };
  copy(doc.body, out);
  return out.innerHTML;
}

/** Segment text → HTML: escape the words, put each {N} back as its tag's display HTML. */
function segmentHtml(text: string, tags: Record<number, string>): string {
  let out = "";
  let i = 0;
  for (const m of text.matchAll(/\{(\d+)\}/g)) {
    out += escapeHtml(text.slice(i, m.index));
    const t = tags[Number(m[1])];
    out += t ?? escapeHtml(m[0]);
    i = m.index! + m[0].length;
  }
  return out + escapeHtml(text.slice(i));
}

const stripTags = (t: string) => t.replace(/\{\d+\}/g, "");

/** A field counts as "longer" past this ratio, if it is also this many characters longer. */
const LONG_RATIO = 1.5;
const LONG_MIN_EXTRA = 15;

type Side = "source" | "target" | "changes";

function renderParts(
  parts: PreviewPart[],
  side: Side,
  bySeq: Map<number, PreviewSegment>,
  live: Record<string, string>,
  incoming: Record<number, string>,
): string {
  let html = "";
  for (const p of parts) {
    if (p.t === "html") html += p.v;
    else if (p.t === "text") html += escapeHtml(p.v);
    else {
      const seg = bySeq.get(p.seq);
      if (!seg) {
        html += `<mark data-state="missing">[segment ${p.seq}]</mark>`;
        continue;
      }
      const target = live[seg.id] ?? seg.target;
      if (side === "changes" && !target.trim() && !(incoming[seg.seq] ?? "").trim()) {
        // Nothing sent, nothing written yet: show the source greyed, as in the other views.
        html += `<mark data-seq="${seg.seq}" data-state="untranslated">${segmentHtml(seg.source, seg.tags)}</mark>`;
        continue;
      }
      if (side === "changes") {
        const ops = wordDiff(stripTags(incoming[seg.seq] ?? ""), stripTags(target));
        const changed = ops.some((o) => o.op !== "eq");
        html += `<mark data-seq="${seg.seq}" data-state="${changed ? "changed" : "same"}">`;
        for (const o of ops) {
          const t = escapeHtml(o.text);
          html += o.op === "eq" ? t : o.op === "del" ? `<del>${t}</del>` : `<ins>${t}</ins>`;
        }
        html += "</mark>";
        continue;
      }
      const empty = side === "target" && !target.trim();
      const text = side === "source" || empty ? seg.source : target;
      const state = side === "source" ? "source" : empty ? "untranslated" : seg.status;
      html += `<mark data-seq="${seg.seq}" data-state="${state}">${segmentHtml(text, seg.tags)}</mark>`;
    }
  }
  return sanitize(html);
}

/** Plain visible text of a field (no markup, no tags) on one side. */
function fieldText(parts: PreviewPart[], side: "source" | "target", bySeq: Map<number, PreviewSegment>, live: Record<string, string>): string {
  let out = "";
  for (const p of parts) {
    if (p.t === "text") out += p.v;
    else if (p.t === "seg") {
      const seg = bySeq.get(p.seq);
      if (seg) out += stripTags(side === "source" ? seg.source : live[seg.id] ?? seg.target);
    }
  }
  return out.trim();
}

type View = "side" | "changes" | "phone";

export function TxlfPreviewPane({
  model,
  segments,
  activeSegmentId,
  sourceLangLabel,
  targetLangLabel,
  onPick,
}: {
  model: TxlfPreviewModel;
  segments: PreviewSegment[];
  activeSegmentId: string | null;
  sourceLangLabel: string;
  targetLangLabel: string;
  onPick: (segmentId: string) => void;
}) {
  const bySeq = useMemo(() => new Map(segments.map((s) => [s.seq, s])), [segments]);
  const byId = useMemo(() => new Map(segments.map((s) => [s.id, s])), [segments]);
  const incoming = useMemo(() => model.incoming ?? {}, [model.incoming]);
  const [live, setLive] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [view, setView] = useState<View>("side");
  const [changedOnly, setChangedOnly] = useState(false);
  const [longOnly, setLongOnly] = useState(false);
  // Sanitizing needs the browser's DOMParser: render fields after mount only.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const paneRef = useRef<HTMLDivElement>(null);

  // Follow the translator's typing in any row (debounced), without touching SegmentRow.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pending: Record<string, string> = {};
    const onInput = (e: Event) => {
      const ta = e.target as HTMLElement | null;
      if (!(ta instanceof HTMLTextAreaElement) || ta.name !== "target_text") return;
      const row = ta.closest<HTMLElement>("[data-seg-id]");
      const id = row?.dataset.segId;
      if (!id) return;
      pending[id] = ta.value;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setLive((prev) => ({ ...prev, ...pending }));
      }, 150);
    };
    document.addEventListener("input", onInput, true);
    return () => {
      document.removeEventListener("input", onInput, true);
      if (timer) clearTimeout(timer);
    };
  }, []);

  const activeSeq = activeSegmentId ? byId.get(activeSegmentId)?.seq ?? null : null;

  const rendered = useMemo(
    () =>
      !mounted ? [] : model.entries.map((e) => {
        const seqs = e.parts.flatMap((p) => (p.t === "seg" ? [p.seq] : []));
        const srcText = fieldText(e.parts, "source", bySeq, live);
        const tgtText = fieldText(e.parts, "target", bySeq, live);
        const srcLen = graphemeLength(srcText);
        const tgtLen = graphemeLength(tgtText);
        const long = tgtLen > 0 && tgtLen >= srcLen * LONG_RATIO && tgtLen - srcLen >= LONG_MIN_EXTRA;
        const changed = seqs.some((n) => {
          const s = bySeq.get(n);
          return !!s && stripTags(incoming[n] ?? "").trim() !== stripTags(live[s.id] ?? s.target).trim();
        });
        return {
          key: e.key,
          page: e.page,
          seqs,
          long,
          growth: srcLen ? Math.round((tgtLen / srcLen - 1) * 100) : 0,
          changed,
          source: renderParts(e.parts, "source", bySeq, live, incoming),
          target: renderParts(e.parts, view === "changes" ? "changes" : "target", bySeq, live, incoming),
        };
      }),
    [mounted, model.entries, bySeq, live, incoming, view],
  );

  const changedCount = rendered.filter((r) => r.changed).length;
  const longCount = rendered.filter((r) => r.long).length;

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return rendered.filter((r) => {
      if (view === "changes" && changedOnly && !r.changed) return false;
      if (longOnly && !r.long) return false;
      if (!q) return true;
      return r.key.toLowerCase().includes(q) ||
        r.seqs.some((n) => {
          const s = bySeq.get(n);
          return !!s && (s.source.toLowerCase().includes(q) || (live[s.id] ?? s.target).toLowerCase().includes(q));
        });
    });
  }, [rendered, filter, bySeq, live, view, changedOnly, longOnly]);

  // Bring the active segment's field into view.
  useEffect(() => {
    if (activeSeq === null) return;
    const el = paneRef.current?.querySelector<HTMLElement>(`[data-entry-seqs~="${activeSeq}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeSeq, view]);

  const onClick = (e: React.MouseEvent) => {
    const mark = (e.target as HTMLElement).closest<HTMLElement>("mark[data-seq]");
    const seq = mark ? Number(mark.dataset.seq) : NaN;
    const seg = Number.isFinite(seq) ? bySeq.get(seq) : undefined;
    if (seg) onPick(seg.id);
  };

  const longBadge = (r: (typeof rendered)[number]) =>
    r.long ? (
      <span
        className="shrink-0 rounded bg-amber-100 text-amber-800 px-1 text-[10px] font-semibold"
        title="Much longer than the source: check that it fits on the device screen."
      >
        +{r.growth}% longer
      </span>
    ) : null;

  // Group the shown fields by page for headers (and phone frames).
  const byPage: Array<{ page: string | undefined; rows: typeof shown }> = [];
  for (const r of shown) {
    const last = byPage[byPage.length - 1];
    if (last && last.page === r.page) last.rows.push(r);
    else byPage.push({ page: r.page, rows: [r] });
  }
  const pageLabel = (p: string | undefined) => (p ? p.replace(/^page-/, "Page ") : "");

  const tab = (v: View, label: string, extra?: string) => (
    <button
      type="button"
      onClick={() => setView(v)}
      className={[
        "px-2 py-0.5 text-[11px] rounded",
        view === v ? "bg-[color:var(--color-slate-800,#1e293b)] text-white" : "text-[color:var(--color-slate-600)] hover:bg-[color:var(--color-slate-100)]",
      ].join(" ")}
    >
      {label}{extra ? <span className="opacity-70"> {extra}</span> : null}
    </button>
  );

  return (
    <div className="flex flex-col min-h-0 overflow-hidden border-r border-[color:var(--color-border)] bg-[color:var(--color-slate-50)]">
      <style>{`
        .txlf-field mark { background: transparent; color: inherit; border-radius: 3px; cursor: pointer; padding: 0 1px; }
        .txlf-field mark:hover { background: #e0e7ff; }
        .txlf-field mark[data-state="untranslated"] { color: #94a3b8; font-style: italic; }
        .txlf-field mark[data-state="missing"] { color: #b91c1c; }
        .txlf-field mark[data-seq="${activeSeq ?? "none"}"] { background: #fde68a; outline: 2px solid #f59e0b; }
        .txlf-field p { margin: 0 0 .35em; }
        .txlf-field ul, .txlf-field ol { padding-left: 1.2em; margin: 0 0 .35em; }
        .txlf-field del { background: #fee2e2; color: #991b1b; text-decoration: line-through; }
        .txlf-field ins { background: #dcfce7; color: #166534; text-decoration: none; }
        .txlf-phone .txlf-field { font-size: 16px; line-height: 1.4; overflow-wrap: anywhere; }
      `}</style>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-[color:var(--color-border)] bg-white">
        <span className="text-xs font-bold uppercase tracking-wide text-[color:var(--color-slate-500)]">Screen preview</span>
        <span className="text-[11px] text-[color:var(--color-slate-400)]">
          {model.entries.length} fields · {segments.length} segments
        </span>
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Find in preview"
          className="ml-auto w-36 rounded border border-[color:var(--color-slate-200)] px-2 py-1 text-xs"
        />
        <div className="w-full flex flex-wrap items-center gap-1">
          {tab("side", "Side by side")}
          {tab("changes", "Changes", mounted ? `(${changedCount})` : undefined)}
          {tab("phone", "Phone")}
          <span className="ml-auto flex items-center gap-3 text-[11px] text-[color:var(--color-slate-600)]">
            {view === "changes" && (
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={changedOnly} onChange={(e) => setChangedOnly(e.target.checked)} />
                Changed only
              </label>
            )}
            <label className="flex items-center gap-1" title="Target much longer than the source">
              <input type="checkbox" checked={longOnly} onChange={(e) => setLongOnly(e.target.checked)} />
              Long only{mounted ? ` (${longCount})` : ""}
            </label>
          </span>
        </div>
      </div>
      {model.warning && (
        <div className="px-3 py-2 text-xs bg-amber-50 text-amber-800 border-b border-amber-200">{model.warning}</div>
      )}
      {model.segmentCount !== segments.length && (
        <div className="px-3 py-2 text-xs bg-red-50 text-red-800 border-b border-red-200">
          The file has {model.segmentCount} segments but the job has {segments.length}; the preview may be misaligned.
        </div>
      )}
      {view === "changes" && (
        <div className="px-3 py-1.5 text-[11px] bg-white border-b border-[color:var(--color-border)] text-[color:var(--color-slate-500)]">
          {targetLangLabel} compared with the text GlobalLink sent in the file:
          <del className="mx-1 bg-red-100 text-red-800">removed</del>
          <ins className="no-underline bg-green-100 text-green-800">added</ins>
        </div>
      )}
      <div ref={paneRef} className="flex-1 overflow-y-auto p-3 space-y-2" onClick={onClick}>
        {view !== "phone" && (
          <div className="grid grid-cols-2 gap-2 text-[10px] uppercase font-bold tracking-wide text-[color:var(--color-slate-500)] px-1">
            <div>{sourceLangLabel}</div>
            <div>{view === "changes" ? `${targetLangLabel} · changes` : targetLangLabel}</div>
          </div>
        )}
        {view === "phone"
          ? byPage.map((g, gi) => (
              <div key={`${g.page ?? "p"}-${gi}`} className="txlf-phone">
                {g.page && <div className="mt-2 mb-1 text-center text-[11px] font-semibold text-[color:var(--color-slate-500)]">{pageLabel(g.page)}</div>}
                <div className="mx-auto w-[360px] max-w-full rounded-[28px] border-[10px] border-slate-800 bg-white shadow-sm">
                  <div className="mx-auto mt-1 h-1.5 w-16 rounded-full bg-slate-300" />
                  <div className="space-y-3 p-4">
                    {g.rows.map((r) => (
                      <div
                        key={r.key}
                        data-entry-seqs={r.seqs.join(" ")}
                        className={[
                          "relative rounded",
                          activeSeq !== null && r.seqs.includes(activeSeq) ? "ring-2 ring-amber-400" : "",
                          r.long ? "bg-amber-50" : "",
                        ].join(" ")}
                      >
                        <div className="txlf-field" dangerouslySetInnerHTML={{ __html: r.target }} />
                        {r.long && <div className="mt-0.5 flex justify-end">{longBadge(r)}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))
          : byPage.map((g, gi) => (
              <div key={`${g.page ?? "p"}-${gi}`} className="space-y-2">
                {g.page && !filter && (
                  <div className="mt-3 mb-1 text-[11px] font-semibold text-[color:var(--color-slate-500)]">{pageLabel(g.page)}</div>
                )}
                {g.rows.map((r) => {
                  const isActive = activeSeq !== null && r.seqs.includes(activeSeq);
                  return (
                    <div
                      key={r.key}
                      data-entry-seqs={r.seqs.join(" ")}
                      className={[
                        "rounded-md border bg-white p-2",
                        isActive ? "border-amber-400 shadow-sm" : "border-[color:var(--color-slate-200)]",
                      ].join(" ")}
                    >
                      <div className="flex items-center gap-2 mb-1">
                        <div className="text-[10px] text-[color:var(--color-slate-400)] font-mono truncate" title={r.key}>{r.key}</div>
                        {view === "changes" && r.changed && (
                          <span className="shrink-0 rounded bg-indigo-100 text-indigo-800 px-1 text-[10px] font-semibold">changed</span>
                        )}
                        <span className="ml-auto" />
                        {longBadge(r)}
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-sm leading-snug">
                        <div className="txlf-field" dangerouslySetInnerHTML={{ __html: r.source }} />
                        <div className="txlf-field" dangerouslySetInnerHTML={{ __html: r.target }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
        {mounted && shown.length === 0 && (
          <div className="py-8 text-center text-xs text-[color:var(--color-slate-400)]">No fields match.</div>
        )}
      </div>
      {model.contextUrl && /^https:\/\//i.test(model.contextUrl) && (
        <div className="px-3 py-2 border-t border-[color:var(--color-border)] bg-white text-xs">
          <a href={model.contextUrl} target="_blank" rel="noopener noreferrer" className="text-[color:var(--color-indigo-600,#4f46e5)] underline">
            Open in GlobalLink XCompare ↗
          </a>
          <span className="text-[color:var(--color-slate-400)]"> · needs a TransPerfect login</span>
        </div>
      )}
    </div>
  );
}
