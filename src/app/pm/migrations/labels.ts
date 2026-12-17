export const PACKAGE_STATUS: Record<string, string> = {
  draft: "Adding files",
  compared: "Compared",
  in_review: "With linguist",
  done: "Delivered",
  cancelled: "Cancelled",
};
export const JOB_STATUS = (s: string) => (s === "draft" ? "Not assigned" : s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " "));
export const KIND_LABEL: Record<string, string> = {
  paper_source: "Paper English",
  paper_target: "Validated translation",
  xcompare_report: "XCompare report",
  instructions: "Instructions or other",
};
