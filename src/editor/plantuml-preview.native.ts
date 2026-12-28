import {
  escapeAttr,
  escapeHtml,
  extractPlantUmlPlaceholders,
  type PlantUmlPlaceholder,
} from "./plantuml-placeholder";
import { renderPlantUmlWithHost } from "./plantuml-native-render";

export type { PlantUmlPlaceholder };
export { extractPlantUmlPlaceholders };

function normalizeSvg(svg: string): string {
  return svg
    .replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, "")
    .replace(/^\s*<!DOCTYPE[\s\S]*?>\s*/i, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .trim();
}

export async function renderPlantUmlToSvg(
  source: string,
  options: { dark?: boolean } = {},
): Promise<string> {
  if (/^\s*!include(?:once|many)?\b/im.test(source)) {
    throw new Error("PlantUML preview does not support !include in Markdown preview.");
  }
  return normalizeSvg(await renderPlantUmlWithHost(source, options));
}

export async function renderPlantUmlPlaceholderHtml(
  placeholder: PlantUmlPlaceholder,
  options: { dark?: boolean } = {},
): Promise<string> {
  try {
    const svg = await renderPlantUmlToSvg(placeholder.source, options);
    return `<div class="clacko-plantuml clacko-plantuml-rendered" data-clacko-plantuml-id="${escapeAttr(placeholder.id)}">${svg}</div>`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `<div class="clacko-plantuml clacko-plantuml-error" data-clacko-plantuml-id="${escapeAttr(placeholder.id)}">${escapeHtml(message)}</div>`;
  }
}
