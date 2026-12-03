/**
 * The README seeded into the built-in workspace. It doubles as the first thing
 * a new reader sees, so it covers what the app does rather than describing a
 * placeholder file.
 */
import type { Language } from "../../i18n";

const ENGLISH = `# Home

This is the workspace the built-in connection keeps on this device. Everything here is plain files: the agent reads and writes the same folders you see, and nothing leaves the device unless you send it to a model or search the web.

## Start here

- **Ask for something.** "Write a weekly note", "rename these files", "summarise \`notes/plan.md\`". The agent works with the tools below and shows every step.
- **Bring your own model.** Settings → Built-in shows one row per API key. Pick a provider to fill its endpoint, then choose OpenAI or Anthropic as the API format. Chat stays disabled until a key is switched on.
- **Open a file.** Tap the folder on the left of the title bar, or pick one from the file list. Markdown and HTML open in the editor, PDFs and ebooks open in a reader.

## What the agent can do here

| Tool | Use |
| --- | --- |
| \`read_file\` | Text, ebook, and PDF contents. Long files come back in slices. |
| \`write_file\`, \`edit_file\` | Create files, or replace one exact fragment. |
| \`list_directory\`, \`grep\` | Browse folders, search inside text files, ebooks, and PDFs. |
| \`move_file\`, \`copy_file\`, \`delete_path\` | Reorganise. Deleted files go to the trash, not away. |
| \`create_directory\` | New folders. |
| \`remember\` | Durable notes about this workspace, kept outside it. |
| \`fetch_url\`, \`web_search\` | Read a page, or search when a Tavily key is set. |

## Reading

- **Markdown, HTML, text** open in the document view. Tapping the title opens the outline of its headings.
- **PDF** renders a page at a time or as one continuous scroll, depending on Settings → Reading. Text is selectable.
- **EPUB** opens the same way: tap to turn pages, or scroll continuously.
- **Images** open as a preview.

## Comments and revisions

Select text in a document, PDF, or ebook and a comment bar appears. What you write there goes to the agent together with the quote, so it always knows which passage you mean. The agent's edits show up as a revision you can review.

## Files

The file sheet lets you create folders, import documents from other apps, rename, move, and delete. Files opened from other apps land in this workspace automatically.

## Workspaces and sessions

- The grid button on the left opens the workspace list: every connection, its recent workspaces, and their sessions.
- The chat icon in the session title bar switches between sessions. Tapping the title shows that session's usage, model, and thinking strength, plus rename and archive.
- Several sessions can run in different workspaces without interrupting each other.

## Settings

- **Appearance** follows the system or is forced light or dark.
- **Language** follows the system or is pinned to English or Chinese.
- **Page turning** chooses between tapping through pages and scrolling continuously for PDFs and ebooks.
- **Prompts** are the instructions sent when a session starts, and the template used for file comments.

## Privacy

- Files stay in this workspace on the device.
- API keys are stored in the app's own config, not in this folder.
- Only what you send to a model, plus the file text the agent reads, leaves the device.`;

const CHINESE = `# 主页

这是内置连接保存在本机的工作区。这里都是普通文件：agent 读写的目录和你看到的是同一份，除非你把它发给模型或联网搜索，内容不会离开这台设备。

## 从这里开始

- **直接提要求。** 「写一份周报」「把这些文件重命名」「总结 \`notes/plan.md\`」。agent 会用下面的工具完成，并把每一步显示出来。
- **接入自己的模型。** 设置 → 内置：每个 API key 一行。选择服务商会自动填好端点，再选 OpenAI 或 Anthropic 作为接口格式。没有启用任何 key 时聊天是关闭的。
- **打开文件。** 点标题栏左侧的文件夹，或在文件列表里选择。Markdown、HTML 在编辑器里打开，PDF 和电子书在阅读器里打开。

## agent 在这个工作区能做的事

| 工具 | 用途 |
| --- | --- |
| \`read_file\` | 读取文本、电子书、PDF；长文件分段返回。 |
| \`write_file\`、\`edit_file\` | 新建文件，或替换文件中一段确切的文字。 |
| \`list_directory\`、\`grep\` | 浏览目录；在文本、电子书和 PDF 里搜索。 |
| \`move_file\`、\`copy_file\`、\`delete_path\` | 整理文件。删除会进废纸篓。 |
| \`create_directory\` | 新建文件夹。 |
| \`remember\` | 关于这个工作区的长期记忆，保存在工作区之外。 |
| \`fetch_url\`、\`web_search\` | 读取网页；配置 Tavily key 后可以搜索。 |

## 阅读

- **Markdown、HTML、纯文本** 在文档视图里打开。点标题展开大纲，可以看到全文的标题层级。
- **PDF** 可以一页页点按翻页，也可以连续滚动，取决于「设置 → 阅读」。文字可以选中。
- **EPUB** 同样支持两种方式：点按翻页，或上下滑动连续阅读。
- **图片** 直接预览。

## 批注与修改

在文档、PDF 或电子书里选中文字，会出现评论栏。你写的内容会连同选中的原文一起发给 agent，所以它知道你说的是哪一段。agent 的改动会以「修订」的形式呈现，方便你逐条确认。

## 文件

文件面板支持新建文件夹、从其他 App 导入文档、重命名、移动和删除。从其他 App 打开的文件会自动落到这个工作区。

## 工作区与会话

- 左上角的网格按钮打开工作区列表：每个连接、最近打开的工作区，以及它们的会话。
- 会话标题栏左侧的按钮用来切换会话；点标题本身显示这个会话的用量、模型和思考强度，以及重命名、归档。
- 多个工作区里的会话可以同时运行，互不打断。

## 设置

- **外观**：跟随系统，或固定浅色 / 深色。
- **语言**：跟随系统，或固定英文 / 中文。
- **翻页方式**：PDF 和电子书是点按翻页，还是上下滑动连续阅读。
- **提示词**：新建会话时发送的系统提示词，以及文件评论使用的模板。

## 隐私

- 文件只保存在本机这个工作区里。
- API key 存在 App 自己的配置里，不在这个目录。
- 离开设备的只有你发给模型的内容，以及 agent 读取的文件文本。`;

export function workspaceReadme(language: Language): string {
  return language === "zh" ? CHINESE : ENGLISH;
}

/**
 * The text this file used to contain. A workspace that still holds it verbatim
 * has never been edited, so it can be replaced by the current version; anything
 * else is left alone.
 */
export const LEGACY_README = `# Home

This workspace lives inside Clacko on this device.

- Ask the agent to create or edit files here.
- Use Search to look across text files and ebooks.
- Web search is available when a Tavily key is configured.
`;
