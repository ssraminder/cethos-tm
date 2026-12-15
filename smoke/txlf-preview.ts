// eCOA screen preview model: npx tsx smoke/txlf-preview.ts
// Synthetic fixture shaped like a GlobalLink Lunexis-style export (no client content).
import assert from "node:assert/strict";
import { buildTxlfPreview, tagDisplayHtml } from "../src/lib/ecoa/txlf-preview";
import { parseTxlf } from "../src/lib/xliff/txlf";

const UA = (ctx: string, url?: string) =>
  ` gs4tr:user-attributes="&lt;attrs json-context=&quot;${ctx}&quot;${url ? ` context_url=&quot;${url}&quot;` : ""}/&gt;"`;
const TXLF = `<?xml version="1.0" encoding="UTF-8"?><xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2" xmlns:gs4tr="http://www.gs4tr.org/schema/xliff-ext"><file original="demo.json" datatype="x-json" source-language="en-US" target-language="fr-FR"><header><skl><internal-file>{
  "k_title": "&lt;p class=\\"x\\"&gt;\uFFFC{paragraph-1-1}\uFFFC&lt;/p&gt;",
  "k_intro": "\uFFFC{paragraph-1-2}\uFFFC",
  "k_q": "&lt;p&gt;\uFFFC{paragraph-2-1}\uFFFC&lt;/p&gt;",
  "k_lock": "\uFFFC{paragraph-2-2}\uFFFC",
  "plain": "no placeholder"
}</internal-file></skl></header><body><group id="page-1" restype="x-page">
<group id="paragraph-1-1"${UA("/k_title", "https://example.invalid/preview/submissions/1/blueprints/2")}><trans-unit id="1-1-1"><source>Demo</source><target state="translated">Démo</target></trans-unit></group>
<group id="paragraph-1-2"${UA("/k_intro")}><trans-unit id="1-2-1"><source>Read this.</source><target>Lisez.</target><gs4tr:ws pos="after"> </gs4tr:ws></trans-unit><trans-unit id="1-2-2"><source>Then answer.</source></trans-unit></group>
</group><group id="page-2" restype="x-page">
<group id="paragraph-2-1"${UA("/k_q")}><trans-unit id="2-1-1"><source>Pain <bpt id="0" rid="1">&lt;u&gt;</bpt>today<ept id="1" rid="1">&lt;/u&gt;</ept>?</source></trans-unit></group>
<group id="paragraph-2-2"${UA("/k_lock")}><trans-unit id="2-2-1" gs4tr:locked="true"><source>ID-7</source><target>ID-7</target></trans-unit></group>
</group></body></file></xliff>`;

const m = buildTxlfPreview(TXLF);
assert.equal(m.warning, undefined);
assert.equal(m.contextUrl, "https://example.invalid/preview/submissions/1/blueprints/2");
assert.equal(m.segmentCount, parseTxlf(TXLF).units.length, "seq numbering matches the job's segments");
assert.deepEqual(m.entries.map((e) => e.key), ["k_title", "k_intro", "k_q", "k_lock"], "one entry per JSON value with a placeholder");
assert.deepEqual(m.entries.map((e) => e.page), ["page-1", "page-1", "page-2", "page-2"]);
assert.deepEqual(m.entries[0].parts, [{ t: "html", v: '<p class="x">' }, { t: "seg", seq: 1 }, { t: "html", v: "</p>" }]);
assert.deepEqual(m.entries[1].parts, [{ t: "seg", seq: 2 }, { t: "text", v: " " }, { t: "seg", seq: 3 }], "multi-unit paragraph with whitespace");
assert.deepEqual(m.entries[3].parts, [{ t: "text", v: "ID-7" }], "locked unit filled with its text");
const tags = parseTxlf(TXLF).units[3].source_tags;
assert.deepEqual(tagDisplayHtml(tags), { 1: "<u>", 2: "</u>" });

// No skeleton → one entry per paragraph, with a warning.
const bare = buildTxlfPreview(TXLF.replace(/<header>[\s\S]*<\/header>/, ""));
assert.ok(bare.warning);
assert.equal(bare.entries.length, 4);
assert.equal(bare.entries[0].key, "k_title");
console.log("txlf preview OK");
