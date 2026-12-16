/** The row check on its own: no database, no files. npx tsx smoke/migration-compare.ts */
import assert from "node:assert/strict";
import { compareRows, findInconsistencies } from "../src/lib/ecoa/migration/compare";

const u = (seq: number, source: string, prefill = "") => ({ seq, id: String(seq), source, prefill });
const L = (...t: string[]) => t.map((x) => ({ t: x }));
const EN = L("No pain", "Extreme pain", "Circle one answer.", "Read this first.");
const XX = L("ek", "don", "teen char", "paach saha.");

// Documents that line up: the validated line for each row is known.
const a = compareRows({ units: [u(1, "No pain", "ek"), u(2, "Extreme pain", "ek"), u(3, "{1}Read this first.{2}", "paach saha."), u(4, "Extreme pain", "don")], paperSource: EN, paperTarget: XX });
assert.equal(a[0].action, "keep");
assert.deepEqual(a[0].flags, []);
assert.equal(a[1].action, "edit", "another row's translation is replaced with the right one");
assert.equal(a[1].proposed, "don");
assert.equal(a[2].proposed, "{1}paach saha.{2}", "missing outer tags put back");
assert.equal(a[3].action, "keep");

// Documents that do not line up: validated wording, but the row has to be checked.
const b = compareRows({ units: [u(1, "No pain", "ek"), u(2, "Extreme pain", "ek"), u(3, "Read this first.", "paach saha.")], paperSource: EN, paperTarget: L("title", ...XX.map((x) => x.t)) });
assert.equal(b[0].action, "review");
assert.equal(b[1].action, "review", "one translation under two different English texts");
assert.equal(b[2].action, "keep");
assert.deepEqual(b[2].flags, ["check_row"]);

// The English changed and the tags were lost: the tags come back, the decision stays open.
const d = compareRows({ units: [u(1, "{1}Select one answer.{2}", "teen char")], paperSource: EN, paperTarget: XX });
assert.equal(d[0].proposed, "{1}teen char{2}");
assert.equal(d[0].action, "review");
assert.ok(d[0].flags.includes("source_changed"));
assert.ok(!a[1].flags.includes("not_in_reference"), "replaced with the validated wording, so no longer flagged");

// Nothing to compare with.
const c = compareRows({ units: [u(1, "No pain", "ek")], paperSource: [], paperTarget: [] });
assert.equal(c[0].similarity, null);
assert.equal(c[0].action, "review");

const odd = findInconsistencies([
  { key: "1", file: "A", group: "g", source: "Next", target: "x", validated: false },
  { key: "2", file: "B", group: "g", source: "Next", target: "x", validated: false },
  { key: "3", file: "C", group: "g", source: "Next", target: "y", validated: false },
]);
assert.deepEqual([...odd.keys()], ["3"]);
console.log("migration compare OK");
