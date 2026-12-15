// GlobalLink .txlf round-trip: npx tsx smoke/txlf-roundtrip.ts
// Synthetic fixture shaped like a GlobalLink export (no client content).
import assert from "node:assert/strict";
import { parseTxlf, spliceTxlf } from "../src/lib/xliff/txlf";

const TXLF = `<?xml version="1.0" encoding="UTF-8"?><xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2" xmlns:gs4tr="http://www.gs4tr.org/schema/xliff-ext"><file original="a.json" datatype="x-json" source-language="en-US" target-language="fr-FR"><header><skl><internal-file>{"k": "￼{paragraph-1-1}￼"}</internal-file></skl></header><body><group id="page-1" restype="x-page">
<group id="p1"><trans-unit id="1-1-1" gs4tr:wordcount="1"><source>Begin</source>
<target gs4tr:seginfo="x" state="translated">Commencer</target></trans-unit></group>
<group id="p2"><trans-unit id="1-2-1"><source>Thanks.</source>
<target state="needs-translation">Merci.</target><gs4tr:ws pos="after"> </gs4tr:ws></trans-unit></group>
<group id="p3"><trans-unit id="1-3-1"><source>Pick <bpt id="0" rid="1">&lt;u&gt;</bpt>one<ept id="1" rid="1">&lt;/u&gt;</ept>.</source>
<alt-trans alttranstype="previous-version"><target>Ancienne</target></alt-trans></trans-unit></group>
<group id="p4"><trans-unit id="1-4-1" gs4tr:locked="true"><source>LOCKED</source><target state="final">LOCKED</target></trans-unit></group>
</group></body></file></xliff>`;

const p = parseTxlf(TXLF);
assert.equal(p.source_lang, "en-US");
assert.equal(p.target_lang, "fr-FR");
assert.deepEqual(p.units.map((u) => u.id), ["1-1-1", "1-2-1", "1-3-1"], "locked unit skipped");
assert.equal(p.units[2].source_text, "Pick {1}one{2}.", "bpt/ept become single placeholders");
assert.equal(p.units[2].target_text, undefined, "alt-trans is not the translation");

const segs = new Map(p.units.map((u, i) => [i + 1, { target_text: u.target_text ?? "", status: "draft", tags: u.source_tags }]));
assert.equal(spliceTxlf(TXLF, segs).xml, TXLF, "no edits → byte-identical");

segs.get(2)!.status = "translated";
segs.get(3)!.target_text = "Choisissez {1}un{2}.";
segs.get(3)!.status = "translated";
const out = spliceTxlf(TXLF, segs, { now: new Date("2026-01-01T00:00:00Z") });
assert.equal(out.updated, 2);
assert.ok(out.xml.includes(`<target state="translated">Merci.</target>`), "confirmed unit state raised");
assert.ok(out.xml.includes(`state="translated">Choisissez <bpt id="0" rid="1">&lt;u&gt;</bpt>un<ept id="1" rid="1">&lt;/u&gt;</ept>.</target>\n<alt-trans`), "target inserted before alt-trans with tags");
assert.ok(out.xml.includes(`<trans-unit id="1-3-1" gs4tr:editStatus="modified">`));
assert.ok(out.xml.includes(`<source>LOCKED</source><target state="final">LOCKED</target>`), "locked unit untouched");
assert.ok(out.xml.includes(`<internal-file>{"k": "￼{paragraph-1-1}￼"}</internal-file>`), "skeleton untouched");
assert.equal(parseTxlf(out.xml).units[2].target_text, "Choisissez {1}un{2}.");
console.log("txlf round-trip OK");
