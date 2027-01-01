// Built-in "diary" Folio.
//
// A Folio is a standalone artifact in Documents/Folios/<id>/: its page lives in
// preview/, its data lives in its own items.json, and both the page (through
// window.clackoFolio.items) and the local agent (through the folio_items tool)
// read and write the same items API. No bot owns it.

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta name="clacko-folio" content="diary">
<title>日记本</title>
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
#app { padding: 14px 16px 24px; }
.week { display: flex; justify-content: space-between; gap: 4px; margin-bottom: 16px; }
.day {
  flex: 1; text-align: center; padding: 7px 0 6px;
  border: 0; border-radius: 12px; background: transparent;
  color: #8e8e93; font-size: 11px; font-family: inherit; cursor: pointer;
}
.day .n { display: block; margin-top: 3px; font-size: 15px; font-weight: 600; color: #18181b; }
.day.has::after {
  content: ""; display: block; width: 4px; height: 4px; border-radius: 50%;
  background: #eab308; margin: 3px auto 0;
}
.day.today { background: #fef3c7; color: #a16207; }
.day.today .n { color: #854d0e; }
.hero {
  background: #fafafa; border: 1px solid #f0f0f2; border-radius: 16px;
  padding: 14px 15px; margin-bottom: 16px;
}
.hero .kicker { font-size: 11px; color: #8e8e93; margin-bottom: 6px; letter-spacing: .2px; }
.hero h2 { margin: 0 0 7px; font-size: 17px; line-height: 1.35; }
.hero p { margin: 0 0 8px; font-size: 13.5px; line-height: 1.7; color: #3f3f46; white-space: pre-wrap; }
.hero p:last-child { margin-bottom: 0; }
.hero-actions { display: flex; gap: 8px; margin-top: 12px; }
.pill {
  border: 1px solid #e7e7ec; background: #fff; color: #18181b;
  font-family: inherit; font-size: 12.5px; padding: 7px 11px; border-radius: 10px; cursor: pointer;
}
.pill.primary { border-color: #eab308; background: #fef3c7; color: #854d0e; font-weight: 600; }
.editor-title, .editor-body {
  width: 100%; border: 1px solid #e7e7ec; border-radius: 10px; background: #fff;
  font-family: inherit; color: #18181b; font-size: 14px; padding: 9px 10px; outline: none;
}
.editor-title { font-weight: 600; margin-bottom: 8px; }
.editor-body { min-height: 150px; line-height: 1.7; resize: vertical; }
.section-title { font-size: 12px; color: #8e8e93; margin: 0 0 4px 2px; }
.entry {
  width: 100%; border: 0; background: transparent; text-align: left;
  display: flex; gap: 10px; align-items: baseline; font-family: inherit;
  padding: 10px 2px; border-bottom: 1px solid #f4f4f6; cursor: pointer;
}
.entry .date { width: 66px; flex: none; font-size: 12px; color: #8e8e93; white-space: nowrap; }
.entry .txt {
  flex: 1; font-size: 13.5px; color: #3f3f46;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.empty { padding: 28px 4px; text-align: center; font-size: 13px; color: #8e8e93; }
.write-row {
  margin-top: 14px; padding: 10px 12px; border: 1px dashed #dcdce2;
  border-radius: 12px; font-size: 12.5px; color: #8e8e93; line-height: 1.6;
}
.write-row button {
  border: 0; background: transparent; color: #a16207; font-family: inherit;
  font-size: 13px; font-weight: 600; padding: 0; cursor: pointer;
}
`;

const APP_JS = `(function () {
  var app = document.getElementById('app');
  var api = window.clackoFolio && window.clackoFolio.items;
  var entries = [];
  var selected = null;
  var editing = null;
  var saving = false;
  var loadError = null;
  var actionError = null;
  var WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

  function iso(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, '0');
    var d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }
  function todayIso() { return iso(new Date()); }
  function parseDate(value) {
    var parts = String(value || '').split('-');
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }
  function byDate(value) {
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].date === value) return entries[i];
    }
    return null;
  }
  function escapeHtml(value) {
    return String(value).replace(/[&<>"]/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
    });
  }
  function paragraphs(body) {
    return String(body || '').replace(/\\r\\n/g, '\\n').trim().split(/\\n\\s*\\n/)
      .map(function (part) { return part.trim(); })
      .filter(Boolean);
  }
  function toEntry(item) {
    if (!item || typeof item !== 'object') return null;
    var date = typeof item.date === 'string' ? item.date : '';
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date)) return null;
    var body = typeof item.body === 'string' ? item.body : '';
    var title = typeof item.title === 'string' && item.title.trim()
      ? item.title.trim()
      : (paragraphs(body)[0] || date).slice(0, 24);
    return {
      id: item.id,
      version: item.version,
      date: date,
      title: title,
      body: body,
    };
  }
  function weekAround(anchor) {
    var base = parseDate(anchor);
    var monday = new Date(base);
    var shift = (base.getDay() + 6) % 7;
    monday.setDate(base.getDate() - shift);
    var days = [];
    for (var i = 0; i < 7; i++) {
      var day = new Date(monday);
      day.setDate(monday.getDate() + i);
      days.push(day);
    }
    return days;
  }
  function heroHtml(entry, date) {
    if (editing) {
      return '<div class="kicker">' + editing.date + ' · 周' + WEEKDAYS[parseDate(editing.date).getDay()] + '</div>' +
        '<input id="editor-title" class="editor-title" placeholder="标题" value="' + escapeHtml(editing.title) + '">' +
        '<textarea id="editor-body" class="editor-body" placeholder="今天发生了什么…">' + escapeHtml(editing.body) + '</textarea>' +
        '<div class="hero-actions">' +
          '<button class="pill primary" data-action="save">' + (saving ? '保存中…' : '保存') + '</button>' +
          '<button class="pill" data-action="cancel">取消</button>' +
        '</div>';
    }
    if (!entry) {
      return '<div class="empty">这一天还没有日记。</div>' +
        '<div class="hero-actions"><button class="pill" data-action="new" data-date="' + date + '">写这一天的日记</button></div>';
    }
    var meta = entry.date + ' · 周' + WEEKDAYS[parseDate(entry.date).getDay()];
    var body = paragraphs(entry.body).map(function (p) {
      return '<p>' + escapeHtml(p) + '</p>';
    }).join('');
    return '<div class="kicker">' + meta + '</div>' +
      '<h2>' + escapeHtml(entry.title) + '</h2>' + body +
      '<div class="hero-actions"><button class="pill" data-action="edit" data-date="' + date + '">编辑</button></div>';
  }
  function render() {
    var anchor = editing ? editing.date : (selected || (entries[0] ? entries[0].date : todayIso()));
    var days = weekAround(anchor);
    var week = days.map(function (day) {
      var value = iso(day);
      var entry = !editing && byDate(value);
      var cls = 'day' + (entry ? ' has' : '') + (value === anchor ? ' today' : '');
      return '<button class="' + cls + '" data-date="' + value + '">' +
        WEEKDAYS[day.getDay()] + '<span class="n">' + day.getDate() + '</span></button>';
    }).join('');
    var current = byDate(anchor);
    var others = editing ? [] : entries.filter(function (entry) { return entry.date !== anchor; });
    var list = others.map(function (entry) {
      return '<button class="entry" data-date="' + entry.date + '">' +
        '<span class="date">' + entry.date.slice(5).replace('-', ' 月 ') + ' 日</span>' +
        '<span class="txt">' + escapeHtml(entry.title) + '</span></button>';
    }).join('');
    var message = actionError || loadError;
    var hint = message
      ? '<div class="write-row">' + escapeHtml(message) + '</div>'
      : (entries.length
        ? ''
        : '<div class="write-row">还没有日记。可以让 bot 帮你写，或者 ' +
          '<button data-action="new">写今天的日记</button>。</div>');
    app.innerHTML = '<div class="week">' + week + '</div>' +
      '<div class="hero">' + heroHtml(current, anchor) + '</div>' +
      (others.length ? '<div class="section-title">最近</div>' + list : '') +
      hint;
  }
  function refresh() {
    if (!api) {
      loadError = '条目接口不可用';
      render();
      return;
    }
    api.list().then(function (items) {
      entries = (items || []).map(toEntry).filter(Boolean).sort(function (a, b) {
        return b.date.localeCompare(a.date);
      });
      loadError = null;
      if (!editing) {
        if (!selected || !byDate(selected)) selected = entries[0] ? entries[0].date : todayIso();
      }
      render();
    }).catch(function (error) {
      entries = [];
      loadError = error && error.message ? error.message : '读取失败';
      if (!editing && !selected) selected = todayIso();
      render();
    });
  }
  function startEditing(date) {
    var existing = byDate(date);
    actionError = null;
    editing = {
      date: date,
      title: existing ? existing.title : '',
      body: existing ? existing.body : '',
    };
    selected = date;
    render();
  }
  function saveEditing() {
    if (!editing || saving) return;
    var titleEl = document.getElementById('editor-title');
    var bodyEl = document.getElementById('editor-body');
    editing.title = titleEl ? titleEl.value : editing.title;
    editing.body = bodyEl ? bodyEl.value : editing.body;
    var rawTitle = String(editing.title || '').trim();
    var rawBody = String(editing.body || '').trim();
    if (!rawTitle && !rawBody) return;
    var cleanTitle = rawTitle || '无题';
    var cleanBody = rawBody;
    var date = editing.date;
    var existing = byDate(date);
    var payload = { date: date, title: cleanTitle, body: cleanBody };
    saving = true;
    actionError = null;
    render();
    var request;
    if (existing) {
      request = api.update(existing.id, payload, existing.version);
    } else {
      request = api.create({ id: date, date: date, title: cleanTitle, body: cleanBody });
    }
    request.then(function () {
      saving = false;
      editing = null;
      actionError = null;
      refresh();
    }).catch(function (error) {
      saving = false;
      actionError = error && error.message ? error.message : '保存失败';
      refresh();
    });
  }
  app.addEventListener('click', function (event) {
    var target = event.target.closest('[data-date],[data-action]');
    if (!target) return;
    var action = target.getAttribute('data-action');
    var date = target.getAttribute('data-date');
    if (action === 'save') { saveEditing(); return; }
    if (action === 'cancel') { editing = null; actionError = null; render(); return; }
    if (action === 'edit') { startEditing(date || (selected || todayIso())); return; }
    if (action === 'new') { startEditing(date || selected || todayIso()); return; }
    if (date) { editing = null; actionError = null; selected = date; render(); }
  });
  refresh();
  setInterval(function () { if (!editing && !saving) refresh(); }, 4000);
})();
`;

const SKILL_MD = `# 日记本 Folio

这是「日记本」Folio，位于 \`Documents/Folios/diary/\`。Folio 是独立产物，不属于任何 bot；任何 bot 都可以在用户要求时读写它。

## 数据

- 数据在本目录的 \`items.json\` 里，由页面和 agent 通过同一套条目接口读写；不要直接编辑 \`items.json\`。
- 每条日记是一个 item：

| 字段 | 含义 |
| --- | --- |
| \`id\` | 日期，\`YYYY-MM-DD\` |
| \`version\` | 乐观锁版本，每次更新加 1 |
| \`date\` | 日期，\`YYYY-MM-DD\` |
| \`title\` | 标题 |
| \`body\` | 正文纯文本，段落之间用空行分隔 |

- 修改已有日记前先用 \`get\` 或 \`list\` 读到当前 \`version\`；\`update\` / \`remove\` 必须带 \`version\`。冲突时重新读取再改。
- 新增某天的日记用 \`create({ id: "YYYY-MM-DD", date, title, body })\`；一天只有一条，先查有没有同一天的条目。

## 工具

本地 agent 用 \`folio_items\` 工具，\`folio\` 填 \`"diary"\`：

- \`list\`：列出全部日记条目
- \`get\`：按 \`id\`（日期）取一条
- \`create\`：新建条目
- \`update\`：按 \`id\`、\`data\`、\`version\` 更新
- \`remove\`：按 \`id\`、\`version\` 删除

不要改工作区根目录旧的 \`日记/\` markdown 文件来代替 Folio 条目。

## 页面

页面代码在 \`preview/index.html\`、\`preview/style.css\`、\`preview/app.js\`，通过 \`window.clackoFolio.items\` 读写同一份条目。只有用户明确要求改日记本的显示或交互时才改这些文件；页面要容忍条目缺字段。不要改其他 Folio 或其他 bot 的文件。
`;

/** Page files written under `<folio folder>/preview/`, keyed by path within preview/. */
export const diaryFolioPages: Record<string, string> = {
  "index.html": INDEX_HTML,
  "style.css": STYLE_CSS,
  "app.js": APP_JS,
};

export const diaryFolioSkill = SKILL_MD;

export const diaryFolioManifest = {
  id: "diary",
  name: "日记本",
  chrome: "full" as const,
};
