export interface PlantUmlPlaceholder {
  id: string;
  source: string;
}

const PLACEHOLDER_RE = /<div class="clacko-plantuml clacko-media-loading" data-clacko-plantuml-id="([^"]+)" data-clacko-plantuml-source="([^"]+)" data-clacko-plantuml-state="loading">[\s\S]*?<\/div>/gi;

export function extractPlantUmlPlaceholders(html: string): PlantUmlPlaceholder[] {
  const placeholders: PlantUmlPlaceholder[] = [];
  let match: RegExpExecArray | null;

  while ((match = PLACEHOLDER_RE.exec(html)) !== null) {
    placeholders.push({
      id: match[1] ?? "",
      source: decodeURIComponent(match[2] ?? ""),
    });
  }

  return placeholders;
}

export function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
