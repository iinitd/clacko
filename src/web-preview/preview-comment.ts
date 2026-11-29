import { useSessionStore } from "../stores/session-store";
import { useWebPreviewStore } from "./web-preview-store";
import { DEFAULT_COMMENT_PROMPT, usePreferencesStore } from "../stores/preferences-store";
import { renderCommentPrompt } from "../editor/comment-prompt";
import type { BackendAttachment } from "../backend";

export async function sendPreviewComment(
  comment: string,
  selectionText: string | null,
  attachments?: BackendAttachment[],
) {
  const preview = useWebPreviewStore.getState();
  const previewRoot = preview.snapshot?.previewPath || "preview";
  const workspaceRoot = preview.snapshot?.rootPath || "";
  const selected = selectionText?.trim() || "";
  const instruction = comment.trim() || (selected
    ? "Review this selected preview content and improve it while preserving its meaning."
    : "Review the current web preview and improve it.");
  const stored = usePreferencesStore.getState().commentPrompt;
  const template = stored.trim() ? stored : DEFAULT_COMMENT_PROMPT;
  const rendered = renderCommentPrompt(template, {
    filename: `${previewRoot}/index.html`,
    selection: selected,
    message: instruction,
  });
  const namesFile = /\{filename\}/i.test(template);
  const lines = [
    ...(rendered ? [rendered, ""] : []),
    ...(namesFile ? [] : [`Preview entry: ${previewRoot}/index.html`]),
    workspaceRoot
      ? `Workspace root (preview may reference assets anywhere under here): ${workspaceRoot}/`
      : `Workspace root (preview may reference assets anywhere under here): <workspace root>`,
    "Locate and edit the source file(s) that produce the rendered content.",
    "",
  ];
  if (selected && !/\{selected_text\}/i.test(template)) {
    lines.push("Rendered selection:", '"""', selected, '"""', "");
  }
  // The comment is the message; only append it when the template left no
  // {message} slot for it.
  if (!/\{message\}/i.test(template)) lines.push(instruction);
  await useSessionStore.getState().sendMessage(lines.join("\n"), attachments);
}
