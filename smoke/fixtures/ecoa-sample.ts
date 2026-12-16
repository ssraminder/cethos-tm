// Synthetic GlobalLink .txlf shaped like a Lunexis eCOA export (made-up
// questionnaire text, no client content). Shared by the eCOA smoke tests.
const OBJ = "\uFFFC";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ua = (ctx: string, url?: string) =>
  ` gs4tr:user-attributes="${esc(`<attrs json-context="/${ctx}"${url ? ` context_url="${url}"` : ""}/>`)}"`;
const ph = (id: string) => `${OBJ}{${id}}${OBJ}`;

export const SAMPLE_CONTEXT_URL = "https://xcompare.example.invalid/preview/submissions/100/blueprints/200";

const SKELETON = {
  "a1": `<p class="title">${ph("paragraph-1-1")}</p>`,
  "a2": `<p>${ph("paragraph-1-2")}</p>`,
  "a3": `<p>${ph("paragraph-1-3")}</p>`,
  "a4": ph("paragraph-1-4"),
  "b1": `<p><strong>${ph("paragraph-2-1")}</strong></p>`,
  "b2": `<ul><li>${ph("paragraph-2-2")}</li><li>${ph("paragraph-2-3")}</li></ul>`,
  "b3": ph("paragraph-2-4"),
  "b4": `<p>${ph("paragraph-2-5")}</p>`,
  "version": "3.1",
};

type Unit = { id: string; source: string; target?: string; state?: string; locked?: boolean; alt?: string; wsAfter?: boolean };
type Group = { id: string; ctx: string; units: Unit[] };

const PAGES: Array<{ id: string; groups: Group[] }> = [
  {
    id: "page-1",
    groups: [
      { id: "paragraph-1-1", ctx: "a1", units: [{ id: "1-1-1", source: "Daily Wellbeing Diary" }] },
      {
        id: "paragraph-1-2", ctx: "a2",
        units: [
          { id: "1-2-1", source: "Please answer each question about today.", wsAfter: true },
          { id: "1-2-2", source: "There are no right or wrong answers." },
        ],
      },
      {
        id: "paragraph-1-3", ctx: "a3",
        units: [{
          id: "1-3-1",
          source: `How rested did you feel <bpt id="1" rid="1">&lt;u&gt;</bpt>this morning<ept id="2" rid="1">&lt;/u&gt;</ept>?`,
        }],
      },
      { id: "paragraph-1-4", ctx: "a4", units: [{ id: "1-4-1", source: "Next", target: "पुढे", state: "translated" }] },
    ],
  },
  {
    id: "page-2",
    groups: [
      { id: "paragraph-2-1", ctx: "b1", units: [{ id: "2-1-1", source: "Select one answer.", alt: "Choose one answer." }] },
      { id: "paragraph-2-2", ctx: "b2", units: [{ id: "2-2-1", source: "Not at all" }] },
      { id: "paragraph-2-3", ctx: "b2", units: [{ id: "2-3-1", source: "Very much" }] },
      { id: "paragraph-2-4", ctx: "b3", units: [{ id: "2-4-1", source: "WBD-01", target: "WBD-01", locked: true }] },
      { id: "paragraph-2-5", ctx: "b4", units: [{ id: "2-5-1", source: "Thank you for completing today's diary." }] },
    ],
  },
];

export function buildSampleTxlf(): string {
  let first = true;
  const body = PAGES.map((p) => {
    const groups = p.groups.map((g) => {
      const attrs = ua(g.ctx, first ? SAMPLE_CONTEXT_URL : undefined);
      first = false;
      const units = g.units.map((u) => {
        const lock = u.locked ? ` gs4tr:locked="true"` : "";
        const target = u.target !== undefined ? `<target${u.state ? ` state="${u.state}"` : ""}>${u.target}</target>` : "";
        const alt = u.alt ? `<alt-trans><source>${u.alt}</source><target>पर्याय</target></alt-trans>` : "";
        const ws = u.wsAfter ? `<gs4tr:ws pos="after"> </gs4tr:ws>` : "";
        return `<trans-unit id="${u.id}"${lock}><source>${u.source}</source>${target}${alt}${ws}</trans-unit>`;
      }).join("\n");
      return `<group id="${g.id}"${attrs}>\n${units}\n</group>`;
    }).join("\n");
    return `<group id="${p.id}" restype="x-page">\n${groups}\n</group>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2" xmlns:gs4tr="http://www.gs4tr.org/schema/xliff-ext">
<file original="Sample_Wellbeing_Diary.json" datatype="x-json" source-language="en-US" target-language="mr-IN">
<header><skl><internal-file>${esc(JSON.stringify(SKELETON, null, 2))}</internal-file></skl></header>
<body>
${body}
</body>
</file>
</xliff>
`;
}
