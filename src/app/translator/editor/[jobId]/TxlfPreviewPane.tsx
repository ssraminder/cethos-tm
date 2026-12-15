"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PreviewPart, TxlfPreviewModel } from "@/lib/ecoa/txlf-preview";

/**
 * Left pane of the editor for GlobalLink .txlf jobs (eCOA screens): every
 * field of the original screen file, source and target side by side, with
 * the segments filled in. The target column follows what the translator
 * types. Focusing a row highlights its text here; clicking text here selects
 * its row.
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
  "table", "thead", "tbody", "tr", "td", "th",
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

function renderParts(
  parts: PreviewPart[],
  side: "source" | "target",
  bySeq: Map<number, PreviewSegment>,
  live: Record<string, string>,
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
      const empty = side === "target" && !target.trim();
      const text = side === "source" || empty ? seg.source : target;
      const state = side === "source" ? "source" : empty ? "untranslated" : seg.status;
      html += `<mark data-seq="${seg.seq}" data-state="${state}">${segmentHtml(text, seg.tags)}</mark>`;
    }
  }
  return sanitize(html);
}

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
  const [live, setLive] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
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
      if (!(ta instanceof HTMLTextAreaElement)) return;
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
      !mounted ? [] : model.entries.map((e) => ({
        key: e.key,
        page: e.page,
        seqs: e.parts.flatMap((p) => (p.t === "seg" ? [p.seq] : [])),
        source: renderParts(e.parts, "source", bySeq, live),
        target: renderParts(e.parts, "target", bySeq, live),
      })),
    [mounted, model.entries, bySeq, live],
  );

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rendered;
    return rendered.filter((r) =>
      r.key.toLowerCase().includes(q) ||
      r.seqs.some((n) => {
        const s = bySeq.get(n);
        return !!s && (s.source.toLowerCase().includes(q) || (live[s.id] ?? s.target).toLowerCase().includes(q));
      }),
    );
  }, [rendered, filter, bySeq, live]);

  // Bring the active segment's field into view.
  useEffect(() => {
    if (activeSeq === null) return;
    const el = paneRef.current?.querySelector<HTMLElement>(`[data-entry-seqs~="${activeSeq}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeSeq]);

  const onClick = (e: React.MouseEvent) => {
    const mark = (e.target as HTMLElement).closest<HTMLElement>("mark[data-seq]");
    const seq = mark ? Number(mark.dataset.seq) : NaN;
    const seg = Number.isFinite(seq) ? bySeq.get(seq) : undefined;
    if (seg) onPick(seg.id);
  };

  let lastPage: string | undefined;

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
      `}</style>
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[color:var(--color-border)] bg-white">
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
      </div>
      {model.warning && (
        <div className="px-3 py-2 text-xs bg-amber-50 text-amber-800 border-b border-amber-200">{model.warning}</div>
      )}
      {model.segmentCount !== segments.length && (
        <div className="px-3 py-2 text-xs bg-red-50 text-red-800 border-b border-red-200">
          The file has {model.segmentCount} segments but the job has {segments.length}; the preview may be misaligned.
        </div>
      )}
      <div ref={paneRef} className="flex-1 overflow-y-auto p-3 space-y-2" onClick={onClick}>
        <div className="grid grid-cols-2 gap-2 text-[10px] uppercase font-bold tracking-wide text-[color:var(--color-slate-500)] px-1">
          <div>{sourceLangLabel}</div>
          <div>{targetLangLabel}</div>
        </div>
        {shown.map((r) => {
          const header = r.page && r.page !== lastPage ? r.page : null;
          lastPage = r.page ?? lastPage;
          const isActive = activeSeq !== null && r.seqs.includes(activeSeq);
          return (
            <div key={r.key}>
              {header && !filter && (
                <div className="mt-3 mb-1 text-[11px] font-semibold text-[color:var(--color-slate-500)]">{header.replace(/^page-/, "Page ")}</div>
              )}
              <div
                data-entry-seqs={r.seqs.join(" ")}
                className={[
                  "rounded-md border bg-white p-2",
                  isActive ? "border-amber-400 shadow-sm" : "border-[color:var(--color-slate-200)]",
                ].join(" ")}
              >
                <div className="text-[10px] text-[color:var(--color-slate-400)] font-mono truncate mb-1" title={r.key}>{r.key}</div>
                <div className="grid grid-cols-2 gap-3 text-sm leading-snug">
                  <div className="txlf-field" dangerouslySetInnerHTML={{ __html: r.source }} />
                  <div className="txlf-field" dangerouslySetInnerHTML={{ __html: r.target }} />
                </div>
              </div>
            </div>
          );
        })}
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
