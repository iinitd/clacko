// Concise creation instructions: the detailed skill + starter templates are
// built into the workspace CLI and the local folio_scaffold tool.
export const FOLIO_CREATION_GUIDE = `How to create a Folio in this workspace:
1. Choose a short path-safe id (letters, digits, hyphens) and a display name.
2. Scaffold the built-in starter:
   - With a shell: run \`node Folios/.folio-cli.mjs <id> scaffold "<display name>"\`.
   - The built-in local agent can call the \`folio_scaffold\` tool with the same id and name instead.
   The scaffold writes Folios/<id>/ with folio.json, items.json, a working preview page, and SKILL.md (which contains the full data API, item version rules and page guidance).
3. Read Folios/<id>/SKILL.md, then customize preview/ and items to fulfill the user's request. Use the folio_items tool or the CLI for data changes; keep window.clackoFolio.items working.
4. Only touch this Folio's files. When done, tell the user the Folio name and what it does.`;

/** Context prepended to messages sent from a Folio page to the current agent. */
export function folioAgentContext(folioId: string, title?: string | null): string {
  return [
    `Folio context: the user is on the Folio "${title || folioId}" (id: ${folioId}).`,
    `Folder: Folios/${folioId}/`,
    `Instructions: Folios/${folioId}/SKILL.md — read it first. Use the folio_items tool with folio "${folioId}" to read or change this Folio's items; do not edit items.json directly.`,
  ].join("\n");
}

/** Message for a passage selected inside a Folio page. */
export function buildFolioSelectionMessage(
  folioId: string,
  title: string | null | undefined,
  selection: string,
  comment: string,
): string {
  const instruction = comment.trim() || "Update this Folio using the selected content.";
  return [
    folioAgentContext(folioId, title),
    "",
    "Selected text from the Folio page:",
    '"""',
    selection.trim(),
    '"""',
    "",
    instruction,
  ].join("\n");
}
