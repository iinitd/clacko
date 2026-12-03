/**
 * The README seeded into the built-in workspace. It doubles as the first thing
 * a new reader sees, so it covers what the app does rather than describing a
 * placeholder file.
 */
import type { Language } from "../../i18n";

const ENGLISH = `# Home

This is the workspace the built-in connection keeps on this device. Everything here is plain files: the agent reads and writes the same folders you see, and nothing leaves the device unless you send it to a model or search the web.

## Two ways to connect

- **Built-in (this device)**: files live here and the agent runs here too. It needs a model API key from Settings, and this folder is its whole workspace.
- **Remote (OpenCode, Paseo, OpenClaw)**: Clacko connects to your own computer or server. Files, commands, and the agent all run there; this app is the client. Keeping several connections saved means switching between them never interrupts work running on another.

The grid button on the left lists every connection, with its workspaces and sessions underneath.

## Start here

- **Ask for something.** "Write a weekly note", "rename these files", "summarise \`notes/plan.md\`". The agent shows every step it takes.
- **Bring your own model.** Settings → Built-in shows one row per API key: pick a provider to fill its endpoint, then choose OpenAI or Anthropic as the API format. Chat stays disabled until a key is switched on. Remote connections do not need a key here; their model is whatever that machine's agent uses.
- **Open a file.** Tap the folder on the left of the title bar, or pick one from the file list. Markdown and HTML open in the editor, PDFs and ebooks open in a reader.

## What the agent can do (built-in connection)

| Tool | Use |
| --- | --- |
| \`read_file\` | Text, ebook, and PDF contents. Long files come back in slices. |
| \`write_file\`, \`edit_file\` | Create files, or replace one exact fragment. |
| \`list_directory\`, \`grep\` | Browse folders, search inside text files, ebooks, and PDFs. |
| \`move_file\`, \`copy_file\`, \`delete_path\` | Reorganise. Deleted files go to the trash, not away. |
| \`create_directory\` | New folders. |
| \`remember\` | Durable notes about this workspace, kept outside it. |
| \`fetch_url\`, \`web_search\` | Read a page, or search when a Tavily key is set. |

A remote connection runs whatever tools that machine's agent has; this app only shows the calls and their results.

## Reading

- **Markdown, HTML, text** open in the document view. Tapping the title opens the outline of its headings.
- **PDF** renders a page at a time or as one continuous scroll, depending on Settings → Reading. Text is selectable.
- **EPUB** opens the same way: tap to turn pages, or scroll continuously.
- **Images** open as a preview.

## Comments and revisions

Select text in a document, PDF, or ebook and a comment bar appears. What you write there goes to the agent together with the quote, so it always knows which passage you mean, and its edits come back as a revision you can review. This is most complete on local files; a remote connection depends on what its backend offers.

## Files

The file sheet lets you create folders, import documents from other apps, rename, move, and delete. Documents opened from other apps land in the current workspace; a remote workspace reads its files straight from that machine.

## Workspaces and sessions

- The grid button opens the workspace list: every connection, its recent workspaces, and their sessions.
- The chat icon in the session title bar switches sessions. Tapping the title shows that session's usage, model, and thinking strength, plus rename and archive.
- Sessions in different workspaces and on different connections keep running without interrupting each other.

## Settings

- **Appearance** follows the system or is forced light or dark.
- **Language** follows the system or is pinned to English or Chinese.
- **Page turning** chooses between tapping through pages and scrolling continuously for PDFs and ebooks.
- **Prompts** are the instructions sent when a session starts, and the template used for file comments.
- **Connections** is where the built-in model keys live, and where remote servers or pairing links are added.

## Privacy

- Files in the built-in workspace stay on this device.
- API keys are stored in the app's own config, not in this folder.
- With a remote connection the files stay on that machine; this app only reads what it needs to show.
- Only what you send to a model, plus the file text the agent reads, leaves the device.`;

const CHINESE = `# 主页

这是「内置」连接保存在这台设备上的工作区。这里都是普通文件：agent 读写的目录和你看到的是同一份。除非你把内容发给模型或联网搜索，它不会离开这台设备。

## 两种连接方式

- **内置（本机）**：文件在设备上，agent 也在这台设备上运行，需要你在设置里配置模型 API key。这个目录就是它的全部工作区。
- **远程（OpenCode / Paseo / OpenClaw）**：Clacko 连到你自己的电脑或服务器，文件、命令和 agent 都在那台机器上执行，这里只是客户端。同时保存多个连接时，切换其中一个不会打断其他连接上正在运行的任务。

左上角的网格按钮把这些连接统一列在一起：每个连接下面是它的工作区和会话。

## 从这里开始

- **直接提要求。** 「写一份周报」「把这些文件重命名」「总结 \`notes/plan.md\`」。agent 会把每一步显示出来。
- **接自己的模型。** 设置 → 内置：每个 API key 一行，选服务商会自动填好端点，再选 OpenAI 或 Anthropic 作为接口格式。没有启用任何 key 时聊天是关闭的。远程连接不需要在这里配 key，模型由那台机器上的 agent 决定。
- **打开文件。** 点标题栏左侧的文件夹，或在文件列表里选择。Markdown、HTML 在编辑器里打开，PDF 和电子书在阅读器里打开。

## agent 能做的事（以内置连接为例）

| 工具 | 用途 |
| --- | --- |
| \`read_file\` | 读取文本、电子书、PDF；长文件分段返回。 |
| \`write_file\`、\`edit_file\` | 新建文件，或替换文件中一段确切的文字。 |
| \`list_directory\`、\`grep\` | 浏览目录；在文本、电子书和 PDF 里搜索。 |
| \`move_file\`、\`copy_file\`、\`delete_path\` | 整理文件。删除会进废纸篓。 |
| \`create_directory\` | 新建文件夹。 |
| \`remember\` | 关于这个工作区的长期记忆，保存在工作区之外。 |
| \`fetch_url\`、\`web_search\` | 读取网页；配置 Tavily key 后可以搜索。 |

远程连接的工具集由那台机器上的 agent 提供，Clacko 只负责展示调用过程和结果。

## 阅读

- **Markdown、HTML、纯文本** 在文档视图里打开。点标题展开大纲，可以看到全文的标题层级。
- **PDF** 可以一页页点按翻页，也可以连续滚动，取决于「设置 → 阅读」。文字可以选中。
- **EPUB** 同样支持两种方式：点按翻页，或上下滑动连续阅读。
- **图片** 直接预览。

## 批注与修订

在文档、PDF 或电子书里选中文字，会出现评论栏。你写的内容会连同选中的原文一起发给 agent，所以它知道你说的是哪一段；agent 的改动以「修订」的形式呈现，方便逐条确认。这部分在本地文件上最完整，远程连接取决于对方后端提供的能力。

## 文件

文件面板支持新建文件夹、从其他 App 导入文档、重命名、移动和删除。从其他 App 打开的文件会自动落到当前工作区；远程工作区的文件直接读自那台机器。

## 工作区与会话

- 左上角的网格按钮打开工作区列表：每个连接、最近打开的工作区，以及它们的会话。
- 会话标题栏左侧的按钮用来切换会话；点标题显示这个会话的用量、模型和思考强度，以及重命名、归档。
- 多个连接、多个工作区里的会话可以同时运行，互不打断。

## 设置

- **外观**：跟随系统，或固定浅色 / 深色。
- **语言**：跟随系统，或固定英文 / 中文。
- **翻页方式**：PDF 和电子书是点按翻页，还是上下滑动连续阅读。
- **提示词**：新建会话时发送的系统提示词，以及文件评论使用的模板。
- **连接**：内置连接在这里配置模型；远程连接在这里添加服务器地址或配对链接。

## 隐私

- 内置工作区的文件只保存在本机。
- API key 存在 App 自己的配置里，不在这个目录。
- 使用远程连接时，文件始终在那台机器上，Clacko 只读取需要显示的内容。
- 离开设备的只有你发给模型的内容，以及 agent 读取的文件文本。`;

export function workspaceReadme(language: Language): string {
  return language === "zh" ? CHINESE : ENGLISH;
}
