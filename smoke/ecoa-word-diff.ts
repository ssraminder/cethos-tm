// Word diff and length helpers for the eCOA preview: npx tsx smoke/ecoa-word-diff.ts
import assert from "node:assert/strict";
import { graphemeLength, tokenize, wordDiff } from "../src/lib/ecoa/word-diff";
import { buildTxlfPreview } from "../src/lib/ecoa/txlf-preview";
import { buildSampleTxlf } from "./fixtures/ecoa-sample";

const join = (ops: ReturnType<typeof wordDiff>, keep: "eq" | "del" | "ins") =>
  ops.filter((o) => o.op === "eq" || o.op === keep).map((o) => o.text).join("");

// Round-trips: dropping inserts gives "before", dropping deletes gives "after".
for (const [a, b] of [
  ["The quick brown fox", "The slow brown fox jumps"],
  ["", "नवीन मजकूर"],
  ["आज सकाळी तुम्हाला कसे वाटले?", "आज सकाळी तुम्हाला किती थकवा वाटला?"],
  ["Same text.", "Same text."],
  ["Delete me", ""],
]) {
  const ops = wordDiff(a, b);
  assert.equal(join(ops, "del"), a, `before of ${JSON.stringify([a, b])}`);
  assert.equal(join(ops, "ins"), b, `after of ${JSON.stringify([a, b])}`);
}
const ops = wordDiff("one two three", "one 2 three");
assert.ok(ops.some((o) => o.op === "del" && o.text === "two") && ops.some((o) => o.op === "ins" && o.text === "2"));
assert.deepEqual(wordDiff("x", "x"), [{ op: "eq", text: "x" }]);
assert.deepEqual(wordDiff("", ""), []);

// Devanagari: conjuncts and vowel signs stay inside words/graphemes.
assert.equal(tokenize("क्षमा करा").join(""), "क्षमा करा");
assert.equal(graphemeLength("क्षमा"), 2, "conjunct क्ष and मा are one character each");
assert.equal(graphemeLength("Next"), 4);

// The preview model carries what GlobalLink sent, per segment.
const m = buildTxlfPreview(buildSampleTxlf());
const sent = Object.values(m.incoming);
assert.equal(sent.length, m.segmentCount);
assert.ok(sent.includes("पुढे"), "pre-filled target");
assert.ok(!sent.includes("पर्याय"), "alt-trans is not the incoming target");
console.log("ecoa word diff OK");
