/**
 * The README seeded into the built-in workspace. It doubles as the first thing
 * a new reader sees, so it describes what the app does rather than explaining a
 * placeholder file.
 */
import type { Language } from "../../i18n";

const ENGLISH = `# Home

This is Clacko's built-in workspace: the files live on this device and so does the agent. Treat it as a notebook you carry around, except this one can read PDFs, page through ebooks, and rewrite files itself.

## Things you can just say

- "Turn this week's notes into a status update." It reads what is in \`notes/\` and writes the new file.
- "Compare the quotes in these two PDFs." It reads PDF text directly; no conversion step.
- "This paragraph is bloated, tighten it." Select the text, leave a comment, and it rewrites with the passage in hand, showing the edit as a revision.
- "Where did last week's proposal go?" Search by name and by content, including inside ebooks and PDFs.

## What it opens

Markdown, HTML and plain text open in the editor. PDFs and ebooks open in a reader, where PDF text can be selected and commented on. Images open as a preview.

Reading has two paces: tap through pages, or scroll continuously. Switch in Settings → Reading.

## Files and sessions

The folder at the left of the title bar is the file list: new folders, imports from other apps, rename, move, delete (to the trash).

Sessions live on the chat page: switch them from the top-left button, and tap the title for that session's usage, model and thinking strength.

## Two worlds

**Built-in**: files on this device, model keys in Settings. Pick a provider to fill its endpoint, then choose OpenAI or Anthropic as the API format.

**Remote** (OpenCode, Paseo): Clacko connects to your own computer or server; the files, the commands and the agent all run there, and this app is the window.

With several connections saved, switching between them never interrupts work running elsewhere.

## Privacy

Files in the built-in workspace stay on this device. What leaves is what you send to a model, plus the file text the agent reads. API keys live in the app's own config, not in this folder.`;

const CHINESE = `# 主页

这是 Clacko 的内置工作区：文件就在这台设备上，agent 也在这台设备上跑。可以把它当成一个随身草稿本——只不过这个草稿本能读 PDF、能翻电子书，还能自己动手改文件。

## 你可以直接说

- 「把这周的笔记收成一份周报」——它会把 \`notes/\` 里的文件读一遍，写出新的那份。
- 「这两份 PDF 里的报价帮我拉个对比」——PDF 的文字它能读，不用你先转成文本。
- 「这段太啰嗦了，收紧一点」——在文档里选中文字、写评论，它会带着原文改，改动以修订呈现。
- 「上周那份方案放哪了」——按文件名和内容搜，电子书和 PDF 里的字也搜得到。

## 它读得懂什么

Markdown、HTML、纯文本直接在编辑器里打开；PDF 和电子书在阅读器里打开，PDF 的文字可以选中、可以评论；图片直接看。

阅读有两种节奏：点按翻页，或者上下滑动一路读下去，在「设置 → 阅读」里切换。

## 文件和会话

标题栏左边的文件夹是文件列表：新建文件夹、从别的 App 导入、改名、移动、删除（进废纸篓）。

会话在对话页：左上角切换会话；点标题看这个会话的用量、模型和思考强度。

## 两个世界

**内置**：文件在这台设备上，模型 key 在设置里配。选服务商会自动填好端点，再选 OpenAI 或 Anthropic 格式。

**远程**（OpenCode / Paseo）：连到你自己的电脑或服务器，文件、命令、agent 都在那边，Clacko 只是窗口。

同时存着多个连接时，切换其中一个不会打断别处正在跑的任务。

## 隐私

内置工作区的文件不出这台设备。离开的只有你发给模型的内容，以及 agent 读过的文件文本。API key 存在 App 自己的配置里，不在这个目录。`;

export function workspaceReadme(language: Language): string {
  return language === "zh" ? CHINESE : ENGLISH;
}
