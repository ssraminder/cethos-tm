// Made-up GlobalLink .txlf whose translations came back without their tags.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const open = (id: number, t: string) => `<bpt id="${id}" rid="${id}">${esc(`<${t}>`)}</bpt>`;
const close = (id: number, t: string) => `<ept id="${id + 10}" rid="${id}">${esc(`</${t}>`)}</ept>`;

export const TAGGED_ROWS: Array<{ source: string; target: string; state: string }> = [
  { source: "Daily Sample Diary", target: "दैनिक नमुना डायरी", state: "translated" },
  { source: `${open(1, "p")}${open(2, "b")}${open(3, "i")}Canada (English) v1.1${close(3, "i")}${close(2, "b")}${close(1, "p")}`, target: "भारत (मराठी) v2.0", state: "translated" },
  { source: `How rested did you feel ${open(1, "u")}this morning${close(1, "u")}?`, target: "आज सकाळी तुम्हाला किती ताजेतवाने वाटले?", state: "translated" },
  { source: `Please call ${open(1, "b")}555 0100${close(1, "b")} for help.`, target: "मदतीसाठी कृपया 555 0100 वर फोन करा.", state: "translated" },
];

export function buildTaggedTxlf(target = "mr-IN"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2" xmlns:gs4tr="http://www.gs4tr.org/schema/xliff-ext" version="1.2">
<file original="sample.json" source-language="en-US" target-language="${target}" datatype="x-json"><body>
${TAGGED_ROWS.map((r, i) => `<trans-unit id="${i + 1}"><source>${r.source}</source>\n<target state="${r.state}">${r.target}</target></trans-unit>`).join("\n")}
</body></file></xliff>`;
}
