/** Tag checking and placing. Made-up text only.  npx tsx smoke/tags.ts */
import assert from "node:assert/strict";
import { checkTags, placeTags, wordsOnly, type TagKinds } from "../src/lib/jobs/tags";

const six: TagKinds = { 1: "open", 2: "open", 3: "open", 4: "close", 5: "close", 6: "close" };
const two: TagKinds = { 1: "open", 2: "close" };
const four: TagKinds = { 1: "open", 2: "open", 3: "close", 4: "close" };
function place(source: string, target: string, kinds: TagKinds, want: string, sure = true) {
  const r = placeTags(source, target, kinds);
  assert.equal(r.text, want, `${source} + ${target}`);
  assert.equal(r.sure, sure, `sure: ${source} + ${target}`);
  assert.equal(wordsOnly(r.text), wordsOnly(target), "words unchanged");
  assert.equal(checkTags(source, r.text, kinds) === null, sure, `check agrees: ${r.text}`);
  assert.deepEqual(placeTags(source, r.text, kinds).text, r.text, "placing twice changes nothing");
}

// Around the whole text: missing, all at the end, partly there, wrong way round.
const ver = "{1}{2}{3}Canada (English) v1.0{4}{5}{6}";
const want = "{1}{2}{3}भारत (मराठी) v2.0{4}{5}{6}";
for (const t of ["भारत (मराठी) v2.0", "भारत (मराठी) v2.0 {1} {2} {3} {4} {5} {6}", "{1}भारत (मराठी) v2.0{6}", "{4}{5}{6}भारत (मराठी) v2.0{1}{2}{3}", "{2}{1}{3}भारत (मराठी) v2.0{4}{5}{6}{7}"]) {
  assert.ok(checkTags(ver, t, six), t);
  place(ver, t, six, want);
}
assert.equal(checkTags(ver, want, six), null);
assert.equal(checkTags(ver, "", six), null, "an empty translation has no problem yet");
place("{1} Next {2}", "पुढे", two, "{1} पुढे {2}");

// Around part of the text.
const part = "How rested did you feel {1}this morning{2}?";
assert.equal(checkTags(part, "आज {1}सकाळी{2} कसे वाटले?", two), null);
assert.equal(checkTags(part, "{1}आज सकाळी कसे वाटले?{2}", two)?.severity, "major", "around everything instead of a part");
assert.match(checkTags(part, "आज सकाळी कसे वाटले? {1}{2}", two)!.message, /no text between/);
assert.match(checkTags(part, "आज {2}सकाळी{1} कसे वाटले?", two)!.message, /wrong way round/);
place(part, "आज सकाळी कसे वाटले?", two, "आज सकाळी कसे वाटले?{1}{2}", false);
place("Call {1}555 0100{2} now", "आता 555 0100 वर फोन करा", two, "आता {1}555 0100{2} वर फोन करा");
place("Take {1}1{2} of 10", "10 पैकी 1 घ्या", two, "10 पैकी {1}1{2} घ्या");
place("Take {1}{2}10{3}{4} drops", "10 थेंब घ्या", four, "{1}{2}10{3}{4} थेंब घ्या");
place("Say {1}2{2} or 2", "2 किंवा 2 म्हणा", two, "2 किंवा 2 म्हणा{1}{2}", false);
// Correct inner tags stay when only the outer ones are wrong.
place("{1}Feel {2}today{3}?{4}", "{2}आज{3} कसे? {1} {4}", four, "{1}{2}आज{3} कसे?{4}");
assert.match(checkTags("{1}a {2}b{3} c{4}", "{1}अ {2}ब{4} क{3}", four)!.message, /overlap|whole/);

// Stand-alone tags (line breaks, variables).
place("Hello{1}world", "नमस्कार जग", { 1: "empty" }, "नमस्कार जग{1}", false);
assert.equal(checkTags("Hello {1} world", "नमस्कार {1} जग", { 1: "empty" }), null);
assert.equal(checkTags("Press {1}", "{1} दाबा", { 1: "empty" }), null, "a variable at the edge may move");
place("Press {1}.", "दाबा.", { 1: "empty" }, "दाबा.{1}");
// Tags that are not in the source.
place("Plain", "साधे {1}", {}, "साधे");
assert.ok(checkTags("Plain", "साधे {t3}", {}));
// No inventory stored: still complete, at the source's edges.
place("{1}Next{2}", "पुढे", {}, "{1}पुढे{2}");
console.log("tags: ok");
