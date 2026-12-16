// A made-up migration package: two small questionnaires, their paper English
// and "validated" Marathi, and one XCompare report. No client content.
import { Document, Packer, Paragraph, TextRun } from "docx";
import ExcelJS from "exceljs";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
type U = { id: string; s: string; t?: string };
const U_OPEN = `<bpt id="1" rid="1">&lt;u&gt;</bpt>`;
const U_CLOSE = `<ept id="2" rid="1">&lt;/u&gt;</ept>`;

function txlf(name: string, lang: string, units: U[]): string {
  const OBJ = "￼";
  const skeleton: Record<string, string> = {};
  const body = units.map((u, i) => {
    skeleton[`c${i}`] = `<p>${OBJ}{paragraph-1-${i + 1}}${OBJ}</p>`;
    const attrs = esc(`<attrs json-context="/c${i}"/>`).replace(/"/g, "&quot;");
    return `<group id="paragraph-1-${i + 1}" gs4tr:user-attributes="${attrs}"><trans-unit id="${u.id}"><source>${u.s}</source>${u.t !== undefined ? `<target state="needs-review-translation">${u.t}</target>` : ""}</trans-unit></group>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2" xmlns:gs4tr="http://www.gs4tr.org/schema/xliff-ext">
<file original="${name}.json" datatype="x-json" source-language="en-US" target-language="${lang}">
<header><skl><internal-file>${esc(JSON.stringify(skeleton))}</internal-file></skl></header>
<body><group id="page-1" restype="x-page">
${body}
</group></body>
</file>
</xliff>
`;
}

// [paper English, validated Marathi]
const WBD: Array<[string, string]> = [
  ["Daily Wellbeing Diary", "दैनंदिन आरोग्य डायरी"],
  ["Please answer each question about today.", "कृपया आजच्या दिवसाबद्दल प्रत्येक प्रश्नाचे उत्तर द्या."],
  ["There are no right or wrong answers.", "कोणतेही उत्तर बरोबर किंवा चूक नाही."],
  ["Circle one answer.", "एका उत्तरावर गोल करा."],
  ["How rested did you feel this morning?", "आज सकाळी तुम्हाला किती ताजेतवाने वाटले?"],
  ["Not at all", "अजिबात नाही"],
  ["Very much", "खूप जास्त"],
];
const SRD: Array<[string, string]> = [
  ["Sleep Rating Diary", "झोप मूल्यांकन डायरी"],
  ["How many hours did you sleep last night?", "काल रात्री तुम्ही किती तास झोपलात?"],
  ["How would you rate your sleep?", "तुम्ही तुमच्या झोपेला काय दर्जा द्याल?"],
  ["Good", "चांगली"],
  ["Poor", "खराब"],
];

export const WBD_UNITS: U[] = [
  { id: "1-1", s: "Daily Wellbeing Diary", t: "दैनंदिन आरोग्य डायरी" },                                   // keep
  { id: "1-2", s: "Please answer each question about today.", t: "कृपया प्रत्येक प्रश्नाचे उत्तर द्या." }, // file differs -> set to validated
  { id: "1-3", s: "There are no right or wrong answers.", t: "कोणतेही उत्तर बरोबर किंवा चूक नाही." },    // keep
  { id: "1-4", s: "Select one answer.", t: "एका उत्तरावर गोल करा." },                                   // English changed
  { id: "1-5", s: `How rested did you feel ${U_OPEN}this morning${U_CLOSE}?`, t: "आज सकाळी तुम्हाला किती ताजेतवाने वाटले?" }, // tags to place by the underline
  { id: "1-6", s: "Not at all", t: "अजिबात नाही" },                                                    // keep
  { id: "1-7", s: "Very much" },                                                                       // empty -> validated
  { id: "1-8", s: "Next", t: "पुढे" },                                                                  // app text
  { id: "1-9", s: "Your answers have been saved on this device." },                                    // new, empty
];
export const SRD_UNITS: U[] = [
  { id: "1-1", s: "Sleep Rating Diary", t: "झोप मूल्यांकन डायरी" },
  { id: "1-2", s: "How many hours did you sleep last night?", t: "काल रात्री तुम्ही किती तास झोपलात?" },
  { id: "1-3", s: "How would you rate your sleep?", t: "तुम्ही तुमच्या झोपेला काय दर्जा द्याल?" },
  { id: "1-4", s: "Good", t: "चांगली" },
  { id: "1-5", s: "Poor", t: "खराब" },
  { id: "1-6", s: "Next", t: "पुढील" }, // same English as the other file, different translation
];

async function docx(lines: string[], underline?: [string, string]): Promise<Buffer> {
  return Packer.toBuffer(new Document({
    sections: [{
      children: lines.map((l) => {
        if (!underline || l !== underline[0]) return new Paragraph(l);
        const at = l.indexOf(underline[1]);
        return new Paragraph({ children: [new TextRun(l.slice(0, at)), new TextRun({ text: underline[1], underline: {} }), new TextRun(l.slice(at + underline[1].length))] });
      }),
    }],
  }));
}

async function report(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Report");
  ws.addRow(["Source Segment ID", "Source Text", "Source Reference Text", "Tracked Change(s)", "Similarity Score", "Notes", "Source Reference File Name & Segment ID"]);
  SRD_UNITS.forEach((u, i) => {
    const paper = SRD.find(([e]) => e === u.s)?.[0] ?? "";
    ws.addRow([i + 1, u.s, paper, "", paper ? 100 : 0, "", paper ? `SRD-English.docx ${i + 1}` : ""]);
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface FixtureFile { name: string; buffer: Buffer }
export async function buildMigrationPackage(): Promise<FixtureFile[]> {
  return [
    { name: "WBD-01_(mobile)_en-US_3-Sample-JSON-mr-IN.json.txlf", buffer: Buffer.from(txlf("WBD", "mr-IN", WBD_UNITS)) },
    { name: "SRD-02_(mobile)_en-US_5-Sample-JSON-mr-IN.json.txlf", buffer: Buffer.from(txlf("SRD", "mr-IN", SRD_UNITS)) },
    { name: "WBD-01-English-USA.docx", buffer: await docx(WBD.map((x) => x[0]), [WBD[4][0], "this morning"]) },
    { name: "WBD-01-Marathi-India.docx", buffer: await docx(WBD.map((x) => x[1]), [WBD[4][1], "आज सकाळी"]) },
    { name: "SRD-02-English-USA.docx", buffer: await docx(SRD.map((x) => x[0])) },
    { name: "SRD-02-Marathi-India.docx", buffer: await docx(SRD.map((x) => x[1])) },
    { name: "Master XCompare_SRD-02_(mobile)_en-US_5.xlsx", buffer: await report() },
  ];
}
export const wrongLanguageFile = (): FixtureFile => ({ name: "WBD-01_Sample-JSON-gu-IN.json.txlf", buffer: Buffer.from(txlf("WBD", "gu-IN", WBD_UNITS.slice(0, 2))) });
