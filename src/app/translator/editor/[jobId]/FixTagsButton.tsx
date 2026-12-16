"use client";

import { useState, useTransition } from "react";
import { fixTagsAction } from "./qa-actions";

const rows = (n: number) => `${n} row${n === 1 ? "" : "s"}`;

/** Puts the source's tags right in every row of the file. The words never change. */
export function FixTagsButton({ jobId, rows: count }: { jobId: string; rows: number }) {
  const [busy, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function run() {
    setMessage(null);
    start(async () => {
      const res = await fixTagsAction(jobId);
      if (!res.ok) { setMessage({ ok: false, text: res.error }); return; }
      const parts = [
        res.fixed ? `Tags fixed in ${rows(res.fixed)}.` : "",
        res.toConfirm ? `${rows(res.toConfirm)} set to draft: check the tags and confirm.` : "",
        res.byHand.length ? `Place the tags by hand in row${res.byHand.length === 1 ? "" : "s"} ${res.byHand.slice(0, 10).join(", ")}${res.byHand.length > 10 ? "…" : ""}.` : "",
      ].filter(Boolean);
      setMessage({ ok: res.byHand.length === 0, text: parts.join(" ") || "Nothing to fix." });
    });
  }

  return (
    <span className="flex items-center gap-2">
      {count > 0 && <button
        type="button"
        onClick={run}
        disabled={busy}
        title="Put the source's formatting tags in place in every row that needs it. Save what you are typing first."
        className="px-2.5 py-1 rounded-full font-semibold border border-[color:var(--color-teal-200)] bg-[color:var(--color-bg-blue)] text-[color:var(--color-teal-700)] disabled:opacity-50"
      >
        {busy ? "Fixing tags…" : `Fix tags (${count})`}
      </button>}
      {message && <span role="status" className={message.ok ? "text-[color:var(--color-emerald-700)]" : "text-[color:var(--color-amber-800)]"}>{message.text}</span>}
    </span>
  );
}
