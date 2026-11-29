// Resolve a link written inside a document into a workspace-relative path.
//
// Markdown links are usually relative to the document that contains them
// ("02-01-foo.md", "../01-llm/01-01-bar.md"). The app opens files by
// workspace-relative path, so the document path is the base. Root-absolute
// links ("/topics/x.md") are treated as workspace-root-relative rather than
// filesystem-root-relative; anything with a URL scheme is left to the caller.

function normalize(path: string): string | null {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.length > 0 ? out.join("/") : null;
}

export function isExternalLink(href: string): boolean {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(href.trim());
  if (!match) return false;
  // file: is a local path, not an external destination.
  return match[1]!.toLowerCase() !== "file";
}

export function resolveDocumentLink(basePath: string, href: string): string | null {
  let raw = (href || "").trim();
  if (!raw || raw.startsWith("#") || isExternalLink(raw)) return null;

  // A local file URI is still a local path. Strip the scheme and decode it.
  if (/^file:\/\//i.test(raw)) raw = raw.replace(/^file:\/\//i, "");

  // A link may point at a fragment or carry a cache-busting query.
  raw = raw.split("#", 1)[0]!.split("?", 1)[0]!;
  if (!raw) return null;

  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Keep the raw form when it isn't valid percent-encoding.
  }

  // Root-absolute links in documents mean "from the workspace root", not
  // from the filesystem root. Workspace paths themselves never start with /.
  if (raw.startsWith("/")) return normalize(raw.replace(/^\/+/, ""));

  const slash = basePath.lastIndexOf("/");
  const baseDir = slash >= 0 ? basePath.slice(0, slash + 1) : "";
  return normalize(baseDir + raw);
}
