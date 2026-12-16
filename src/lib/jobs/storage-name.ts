/** A file name that is safe inside a storage path. The real name is kept on the record. */
export const safeName = (f: string) => f.normalize("NFKD").replace(/[^\w.()-]+/g, "_").slice(-120);

const MIME_BY_EXT: Record<string, string> = {
  ".sdlxliff": "application/x-xliff+xml",
  ".sdlppx": "application/zip",
  ".sdlrpx": "application/zip",
  ".txlf": "application/x-xliff+xml",
  ".xliff": "application/x-xliff+xml",
  ".xlf": "application/x-xliff+xml",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".json": "application/json",
  ".txt": "text/plain",
  ".md": "text/plain",
  ".html": "text/html",
  ".htm": "text/html",
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

export function resolveContentType(filename: string, browserMime?: string): string {
  if (browserMime && browserMime !== "application/octet-stream") return browserMime;
  const dot = filename.lastIndexOf(".");
  if (dot >= 0) {
    const ext = filename.slice(dot).toLowerCase();
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return browserMime || "application/octet-stream";
}

/**
 * The file with the type our storage accepts. Browsers report none for .txlf and
 * similar, and the storage client takes the type from the file itself: its
 * contentType option is ignored for files picked in a browser.
 */
export const typedBlob = (file: File): Blob => new Blob([file], { type: resolveContentType(file.name) });
