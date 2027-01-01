// Generic Folio starter embedded into the workspace CLI and used by the local
// agent's folio_scaffold tool. Agents copy this scaffold and customize it.

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta name="clacko-folio" content="__FOLIO_ID__">
<title>__FOLIO_NAME__</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<div id="app"></div>
<script src="app.js"></script>
</body>
</html>
`;

const STYLE_CSS = `:root { color-scheme: light; }
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html, body { margin: 0; padding: 0; min-height: 100%; }
body {
  background: #ffffff;
  color: #18181b;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
}
#app { padding: 16px 16px 28px; }
.page-title { margin: 0 0 4px; font-size: 22px; line-height: 1.25; }
.page-hint { margin: 0 0 16px; font-size: 13px; color: #8e8e93; line-height: 1.5; }
.toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.count { font-size: 12px; color: #8e8e93; }
.btn {
  border: 1px solid #e7e7ec; background: #fff; color: #18181b;
  font-family: inherit; font-size: 13px; padding: 8px 12px;
  border-radius: 10px; cursor: pointer;
}
.btn.primary { border-color: #18181b; background: #18181b; color: #fff; font-weight: 600; }
.btn.danger { color: #b91c1c; border-color: #f3d1d1; }
.card {
  background: #fafafa; border: 1px solid #f0f0f2; border-radius: 16px;
  padding: 14px 15px; margin-bottom: 12px;
}
.card h2 { margin: 0 0 6px; font-size: 16px; line-height: 1.35; }
.card p { margin: 0 0 8px; font-size: 13.5px; line-height: 1.65; color: #3f3f46; white-space: pre-wrap; }
.card-actions { display: flex; gap: 8px; margin-top: 10px; }
.editor-title, .editor-body {
  width: 100%; border: 1px solid #e7e7ec; border-radius: 10px; background: #fff;
  font-family: inherit; color: #18181b; font-size: 14px; padding: 9px 10px; outline: none;
}
.editor-title { font-weight: 600; margin-bottom: 8px; }
.editor-body { min-height: 140px; line-height: 1.7; resize: vertical; }
.empty { padding: 28px 4px; text-align: center; font-size: 13px; color: #8e8e93; }
.error { margin-top: 12px; padding: 10px 12px; border: 1px dashed #f3d1d1; border-radius: 12px; font-size: 12.5px; color: #b91c1c; }
`;

const APP_JS = `(function () {
  var root = document.getElementById('app');
  var api = window.clackoFolio && window.clackoFolio.items;
  var items = [];
  var editing = null;
  var saving = false;
  var error = null;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"]/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
    });
  }
  function titleOf(item) {
    return typeof item.title === 'string' && item.title.trim() ? item.title.trim() : '未命名';
  }
  function render() {
    var title = document.title || '小册子';
    var list = items.map(function (item) {
      return '<div class="card">' +
        '<h2>' + escapeHtml(titleOf(item)) + '</h2>' +
        (item.body ? '<p>' + escapeHtml(item.body) + '</p>' : '') +
        '<div class="card-actions">' +
          '<button class="btn" data-action="edit" data-id="' + escapeHtml(item.id) + '">编辑</button>' +
          '<button class="btn danger" data-action="remove" data-id="' + escapeHtml(item.id) + '">删除</button>' +
        '</div>' +
      '</div>';
    }).join('');
    var editor = editing
      ? '<div class="card">' +
          '<input id="editor-title" class="editor-title" placeholder="标题" value="' + escapeHtml(editing.title) + '">' +
          '<textarea id="editor-body" class="editor-body" placeholder="内容…">' + escapeHtml(editing.body) + '</textarea>' +
          '<div class="card-actions">' +
            '<button class="btn primary" data-action="save">' + (saving ? '保存中…' : '保存') + '</button>' +
            '<button class="btn" data-action="cancel">取消</button>' +
          '</div>' +
        '</div>'
      : '';
    root.innerHTML =
      '<h1 class="page-title">' + escapeHtml(title) + '</h1>' +
      '<p class="page-hint">这是小册子的起点页面，可以让 agent 按你的需求继续修改。</p>' +
      '<div class="toolbar"><span class="count">' + items.length + ' 条</span>' +
        '<button class="btn primary" data-action="new">新增</button></div>' +
      editor +
      (items.length && !editing ? list : (editing ? '' : '<div class="empty">还没有内容。</div>')) +
      (error ? '<div class="error">' + escapeHtml(error) + '</div>' : '');
  }
  function refresh() {
    if (!api) {
      error = '条目接口不可用';
      render();
      return;
    }
    api.list().then(function (list) {
      items = (list || []).slice();
      error = null;
      render();
    }).catch(function (failure) {
      error = failure && failure.message ? failure.message : '读取失败';
      render();
    });
  }
  function startEdit(item) {
    editing = {
      id: item ? item.id : null,
      version: item ? item.version : null,
      title: item ? titleOf(item) : '',
      body: item && typeof item.body === 'string' ? item.body : '',
    };
    error = null;
    render();
  }
  function save() {
    if (!editing || saving) return;
    var titleEl = document.getElementById('editor-title');
    var bodyEl = document.getElementById('editor-body');
    editing.title = titleEl ? titleEl.value : editing.title;
    editing.body = bodyEl ? bodyEl.value : editing.body;
    var title = String(editing.title || '').trim();
    var body = String(editing.body || '').trim();
    if (!title && !body) return;
    saving = true;
    error = null;
    render();
    var request = editing.id
      ? api.update(editing.id, { title: title || '未命名', body: body }, editing.version)
      : api.create({ title: title || '未命名', body: body });
    request.then(function () {
      saving = false;
      editing = null;
      refresh();
    }).catch(function (failure) {
      saving = false;
      error = failure && failure.message ? failure.message : '保存失败';
      refresh();
    });
  }
  function remove(id) {
    var item = null;
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === id) { item = items[i]; break; }
    }
    if (!item) return;
    api.remove(item.id, item.version).then(refresh).catch(function (failure) {
      error = failure && failure.message ? failure.message : '删除失败';
      refresh();
    });
  }
  root.addEventListener('click', function (event) {
    var target = event.target.closest('[data-action]');
    if (!target) return;
    var action = target.getAttribute('data-action');
    var id = target.getAttribute('data-id');
    if (action === 'new') { startEdit(null); return; }
    if (action === 'cancel') { editing = null; error = null; render(); return; }
    if (action === 'save') { save(); return; }
    if (action === 'edit' || action === 'remove') {
      var item = null;
      for (var i = 0; i < items.length; i++) {
        if (items[i].id === id) { item = items[i]; break; }
      }
      if (!item) return;
      if (action === 'edit') startEdit(item); else remove(id);
    }
  });
  refresh();
  setInterval(function () { if (!editing && !saving) refresh(); }, 4000);
})();
`;

const SKILL_MD = `# __FOLIO_NAME__ 小册子

这是一个 Clacko 小册子（Folio）的起点脚手架。按用户需求把它改成完整的小册子。

## 显示模式

\`folio.json\` 的 \`chrome\` 控制打开方式：

- \`"full"\`（默认）：打开时盖住顶部 pill 栏，宿主在页面顶部显示和文件查看器一样的 header（左侧最小化按钮 + 居中标题），页面内容在 header 下方。
- \`"pills"\`：保留顶部 pill 栏，页面显示在下方卡片里。

## 文件结构

- \`folio.json\`：小册子的 id、显示名和 \`chrome\` 显示模式。
- \`items.json\`：数据条目，格式 \`{"items":[...]}\`；每条是一个对象，至少有 \`id\`（字符串）和 \`version\`（从 1 开始的整数），其他字段自定。每次修改把 \`version\` 加 1。
- \`preview/index.html\`、\`preview/style.css\`、\`preview/app.js\`：页面代码，自成一体、适配手机，不依赖外部网络、脚本或字体。
- 本文件 \`SKILL.md\`：小册子的数据字段、页面行为和维护规则。

## 数据接口

页面通过宿主注入的 \`window.clackoFolio.items\` 读写本小册子的条目，所有方法返回 Promise：

- \`list()\` → 条目数组
- \`get(id)\` → 单条或 null
- \`create(item)\` → 新建，返回带 \`id\` 和 \`version: 1\` 的条目（未传 id 时宿主生成）
- \`update(id, patch, version)\` → 用 patch 合并，成功后 \`version+1\`；version 不对时拒绝并返回冲突错误
- \`remove(id, version)\` → 删除；version 不对时拒绝

页面只能通过这个接口读写数据；空闲时每 4 秒左右重新 \`list()\`，让 agent 的改动显示出来；保存/冲突错误要显示给用户。

## Agent 修改数据

- 本地 agent：优先用 \`folio_items\` 工具（folio=__FOLIO_ID__，action list/get/create/update/remove；update/remove 必须带当前 version）。
- 有 shell 的 remote agent：运行 \`node Folios/.folio-cli.mjs __FOLIO_ID__ list|get|create|update|remove ...\`，用法与上面的接口一致，带版本检查。
- 没有工具时再直接编辑 \`items.json\`：保留 id，修改后递增 version，不要覆盖无关条目。

## 页面改造

- 可以替换 \`preview/\` 里的页面内容和样式来满足用户需求，但保留通过 \`window.clackoFolio.items\` 读写条目。
- 页面要容忍条目缺字段或数据为空；不要访问网络，不要读写其他小册子或无关文件。
- 完成后把新的数据字段和行为写回本文件顶部相应章节，告诉用户小册子的名称和用途。
`;

/** Starter files with placeholders; folio.json and items.json are added by the caller. */
export const STARTER_FOLIO_FILES: Record<string, string> = {
  "SKILL.md": SKILL_MD,
  "preview/index.html": INDEX_HTML,
  "preview/style.css": STYLE_CSS,
  "preview/app.js": APP_JS,
};

export function escapeFolioName(name: string): string {
  return String(name)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Render the complete starter file set for one Folio id/name. */
export function renderStarterFolioFiles(folioId: string, name: string): Record<string, string> {
  const safeName = escapeFolioName(name);
  const files: Record<string, string> = {
    "folio.json": `${JSON.stringify({ id: folioId, name, chrome: "full" }, null, 2)}\n`,
    "items.json": `${JSON.stringify({ items: [] }, null, 2)}\n`,
  };
  for (const [path, template] of Object.entries(STARTER_FOLIO_FILES)) {
    files[path] = template
      .replaceAll("__FOLIO_ID__", folioId)
      .replaceAll("__FOLIO_NAME__", safeName);
  }
  return files;
}
