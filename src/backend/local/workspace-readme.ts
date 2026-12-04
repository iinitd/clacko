/**
 * The README seeded into the built-in workspace. It doubles as the first thing
 * a new reader sees, so it describes what the app is for rather than explaining
 * a placeholder file.
 */
import type { Language } from "../../i18n";

const ENGLISH = `# Welcome 👏

Hi, I'm Clacko. This is your workspace: the files are here, I'm here too, and you can start whenever — browse around, or just tell me what you want.

## What this is

Clacko is a local-first workspace for writing and code: your files, your model keys, and an agent that runs on a machine you point it at. There is no relay server and nothing is hosted for you.

It exists for working with an agent on real files — reading them, looking things up, rewriting a draft, running a command — and ending up with plain files on disk.

Even without an agent, it is a good local reader: Markdown, PDF and EPUB all open, and documents and ebooks remember where you left off.

## Two ways to run it

**A local agent (BYOK)**: files live on this device and so does the agent. You bring the model key, pick a provider in Settings (OpenAI, Anthropic, DeepSeek, Moonshot, GLM, Qwen…), choose its API format, and requests go straight to that endpoint.

**A remote agent**: connect to your own computer or server (OpenCode, Paseo). Files, commands and the agent all run there; this app is the window.

Several connections can stay saved at once, and switching between them never interrupts work running elsewhere.

## Code and documents in one place

- **Documents**: Markdown, HTML and plain text edit in place; PDFs and ebooks open in a reader, where PDF text can be selected and commented on.
- **Code**: the agent reads files, searches their contents and edits them; on a remote connection it can also run commands on your machine.
- **Together**: notes, drafts and code can share one folder, and the agent sees all of it.

## Data safety

- It only talks to the endpoints you provide: your model API, or your own agent server.
- There is no Clacko relay; requests do not pass through us.
- Files in a local workspace stay on this device, and a remote connection keeps its files on that machine.
- API keys live in the app's own config, not in the workspace folder.`;

const CHINESE = `# 欢迎 👏

Hi，我是 Clacko。这里是你的工作区：文件都在这儿，我也在这儿，随时可以开始——随便翻翻，或者直接告诉我你想做什么。

## 这是什么

Clacko 是一个本地优先的写作与编码工作台：文件是你自己的，模型 key 是你自己的，agent 跑在你自己指定的机器上。没有中转服务器，也不把文档托管到云端。

它给「一边写东西、一边让 agent 干活」用——让 agent 读你的文件、查资料、改稿、跑命令，改完的结果仍然是你磁盘上的普通文件。

即使不连接 agent，它也是个不错的本地阅读器：Markdown、PDF、EPUB 都能直接打开，文档和电子书会记住上次读到哪里。

## 两种工作方式

**本地 agent（BYOK）**：文件在这台设备上，agent 也在这台设备上跑。模型用你自己的 key，在设置里选服务商（OpenAI、Anthropic、DeepSeek、Moonshot、GLM、Qwen…）并指定接口格式，请求直接发到那个 endpoint。

**远程 agent**：连到你自己的电脑或服务器（OpenCode、Paseo），文件、命令、agent 都在那台机器上执行，Clacko 只是窗口。

两种连接可以同时保存多个，切换其中一个不会打断别处正在跑的任务。

## 代码和文档，同一个工作区

- **文档**：Markdown、HTML、纯文本直接编辑；PDF、EPUB 在阅读器里打开，PDF 的文字可以选中、可以评论。
- **代码**：agent 能读文件、按内容搜索、改文件；远程连接下还能在你自己的机器上执行命令。
- **混着用**：笔记、草稿、代码可以放在同一个目录里，agent 一起看。

## 数据安全

- 只和你提供的 endpoint 通信：你填的模型 API，或者你自己的 agent 服务器。
- 没有 Clacko 的中转，请求不经过我们的服务器。
- 本地工作区的文件不离开这台设备；远程连接的文件始终在那台机器上。
- API key 存在 App 自己的配置里，不在工作区目录。`;

export function workspaceReadme(language: Language): string {
  return language === "zh" ? CHINESE : ENGLISH;
}
