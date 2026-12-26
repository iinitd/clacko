import { DOCUMENT_THEME_CSS, EDITOR_DOC_CSS } from "./editor-doc-css";
import type { ThemeName } from "../styles/themes";

// Bump when the shell's DOM/CSS changes so a hot reload replaces a WebView
// that is still holding the previous document HTML.
export const SHARED_DOCUMENT_SHELL_VERSION = "2026-12-26-scroll-chrome";

// A shared HTML shell for read-only document preview. Both web (iframe) and
// native (WebView) render the exact same document, then talk to the React host
// over a tiny bridge for selection, scroll, TOC jumps, revision highlights and
// live asset replacement.
const BRIDGE_SCRIPT = `
(function () {
  var root = document.getElementById('clacko-root');
  var flashWrap = document.getElementById('clacko-flash');
  var lastRange = null;
  var marks = [];

  function post(message) {
    var payload = JSON.stringify(message);
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(payload);
    }
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(payload, '*');
    }
  }

  // A complete HTML document renders in a frame at its own size; scale it down
  // so a page-sized canvas (3840x2560 screenshots) fits the screen.
  function fitHtmlFrames() {
    var frames = document.querySelectorAll('iframe.clacko-html-doc');
    for (var i = 0; i < frames.length; i += 1) {
      (function (frame) {
        // A page-sized document keeps growing as its images decode; measure
        // again each time the frame finishes loading.
        if (!frame.getAttribute('data-clacko-fit-bound')) {
          frame.setAttribute('data-clacko-fit-bound', '1');
          frame.addEventListener('load', function () {
            window.requestAnimationFrame(fitHtmlFrames);
          });
        }
        try {
          var doc = frame.contentDocument;
          var root = doc && doc.documentElement;
          if (!root) return;
          var width = Math.max(root.scrollWidth, root.offsetWidth, 0);
          var height = Math.max(root.scrollHeight, root.offsetHeight, 0);
          if (width <= 0 || height <= 0) return;
          var box = frame.parentElement;
          var available = box ? box.clientWidth : 0;
          var scale = available > 0 ? Math.min(1, available / width) : 1;
          frame.style.width = width + 'px';
          frame.style.height = height + 'px';
          frame.style.transform = 'scale(' + scale + ')';
          if (box) box.style.height = Math.round(height * scale) + 'px';
        } catch (error) {
          // A frame that cannot be measured is left at its natural size.
        }
      })(frames[i]);
    }
  }

  function scheduleFitHtmlFrames() {
    window.requestAnimationFrame(fitHtmlFrames);
    setTimeout(fitHtmlFrames, 120);
    setTimeout(fitHtmlFrames, 400);
  }

  window.addEventListener('load', scheduleFitHtmlFrames);
  window.addEventListener('resize', scheduleFitHtmlFrames);
  document.addEventListener('load', scheduleFitHtmlFrames, true);

  // The empty page's "open files" button lives in the document itself;
  // shell forwards the click to the host, which owns the file sheet.
  document.addEventListener('click', function (event) {
    var target = event.target;
    while (target && target !== document) {
      if (target.classList && target.classList.contains('clacko-empty-action')) {
        post({ type: target.getAttribute('data-clacko-action') || 'open_files' });
        return;
      }
      target = target.parentNode;
    }
  });

  // Code blocks in a document preview get the same copy affordance as chat
  // code blocks. The actual clipboard write happens in the React host, which
  // owns expo-clipboard on native and navigator.clipboard on web.
  (function installCodeCopyButtons() {
    var lastReportedCount = -1;
    function attach() {
      var blocks = document.querySelectorAll('pre');
      if (blocks.length !== lastReportedCount) {
        lastReportedCount = blocks.length;
        post({ type: 'codeCopyReady', count: blocks.length });
      }
      for (var i = 0; i < blocks.length; i++) {
        let pre = blocks[i];
        if (pre.querySelector('.clacko-copy-button')) continue;
        let code = pre.querySelector('code') || pre;
        let button = document.createElement('button');
        button.type = 'button';
        button.className = 'clacko-copy-button';
        button.setAttribute('data-clacko-copy', '1');
        button.setAttribute('aria-label', 'Copy code');
        var copyIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
        var checkIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
        button.innerHTML = copyIcon;
        button.addEventListener('click', function (event) {
          event.preventDefault();
          event.stopPropagation();
          var text = code.innerText || code.textContent || '';
          if (text.length > 0 && text.charCodeAt(text.length - 1) === 10) {
            text = text.slice(0, -1);
          }
          // Web direct copy; native keeps ReactNativeWebView as the path to
          // expo-clipboard in the host.
          if (!window.ReactNativeWebView && navigator.clipboard) {
            navigator.clipboard.writeText(text).catch(function () {});
          }
          post({ type: 'copyCode', text: text });
          button.innerHTML = checkIcon;
          button.setAttribute('aria-label', 'Code copied');
          button.classList.add('is-copied');
          setTimeout(function () {
            button.innerHTML = copyIcon;
            button.setAttribute('aria-label', 'Copy code');
            button.classList.remove('is-copied');
          }, 1400);
        });
        pre.style.position = 'relative';
        pre.appendChild(button);
      }
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', attach);
    } else {
      attach();
    }
    // Documents can be replaced after the first parse (live reloads, plugin
    // content). Re-scan without duplicating existing buttons.
    setTimeout(attach, 0);
    setTimeout(attach, 250);
    if (window.MutationObserver && root) {
      new MutationObserver(attach).observe(root, { childList: true, subtree: true });
    }
  })();

  // The document lives in an iframe on Web, so its touch events never reach
  // the React parent responder. Reserve inward swipes from the iframe edges for
  // the app drawers and cancel Safari's history-navigation default.
  (function installEdgeSwipeBridge() {
    if (window.ReactNativeWebView || !('ontouchstart' in window)) return;
    var edgeSize = 32;
    var side = null;
    var startX = 0;
    var startY = 0;
    var sent = false;
    var listening = false;
    function stop() {
      side = null;
      sent = false;
      if (listening) {
        document.removeEventListener('touchmove', move);
        listening = false;
      }
    }
    function move(event) {
      if (!side || event.touches.length !== 1) { stop(); return; }
      var touch = event.touches[0];
      var dx = touch.clientX - startX;
      var dy = touch.clientY - startY;
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 1.2) { stop(); return; }
      var inward = side === 'left' ? dx > 0 : dx < 0;
      if (!inward || Math.abs(dx) <= 6 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
      if (event.cancelable) event.preventDefault();
      if (!sent && Math.abs(dx) >= 40) {
        sent = true;
        post({ type: 'edgeSwipe', edge: side });
      }
    }
    function start(event) {
      stop();
      if (event.touches.length !== 1) return;
      var touch = event.touches[0];
      side = touch.clientX <= edgeSize
        ? 'left'
        : touch.clientX >= window.innerWidth - edgeSize ? 'right' : null;
      if (!side) return;
      // Safari decides whether to navigate history at gesture start. Waiting
      // for touchmove is too late on iOS, so reserve this narrow edge zone now.
      if (event.cancelable) event.preventDefault();
      startX = touch.clientX;
      startY = touch.clientY;
      document.addEventListener('touchmove', move, { passive: false });
      listening = true;
    }
    document.documentElement.style.overscrollBehaviorX = 'none';
    document.addEventListener('touchstart', start, { passive: false });
    document.addEventListener('touchend', stop, { passive: true });
    document.addEventListener('touchcancel', stop, { passive: true });
  })();

  function clearOverlayMarks() {
    marks.forEach(function (el) {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
    marks = [];
  }

  function drawSelection(range) {
    clearOverlayMarks();
    var rects = Array.prototype.slice.call(range.getClientRects());
    rects.forEach(function (rect) {
      if (rect.width < 1 || rect.height < 1) return;
      var el = document.createElement('span');
      el.className = 'clacko-preview-selection';
      el.style.cssText =
        'position:absolute;pointer-events:none;z-index:2147483000;' +
        'left:' + (rect.left + window.scrollX) + 'px;' +
        'top:' + (rect.top + window.scrollY) + 'px;' +
        'width:' + rect.width + 'px;' +
        'height:' + rect.height + 'px;' +
        'background:rgba(250,204,21,.45);border-radius:3px;' +
        'box-shadow:0 0 0 1px rgba(234,179,8,.2) inset;';
      document.body.appendChild(el);
      marks.push(el);
    });
  }

  function clearSelection() {
    clearOverlayMarks();
    var sel = window.getSelection && window.getSelection();
    if (sel && sel.removeAllRanges) sel.removeAllRanges();
    lastRange = null;
  }

  function collectBlockIds(range) {
    var blockIds = [];
    var blocks = document.querySelectorAll(
      'p[data-lark-block-id],h1[data-lark-block-id],h2[data-lark-block-id],h3[data-lark-block-id],h4[data-lark-block-id],h5[data-lark-block-id],h6[data-lark-block-id],li[data-lark-block-id],pre[data-lark-block-id],table[data-lark-block-id],blockquote[data-lark-block-id]'
    );
    for (var i = 0; i < blocks.length; i++) {
      try {
        if (!range.intersectsNode(blocks[i])) continue;
        var id = blocks[i].getAttribute('data-lark-block-id');
        if (id && blockIds.indexOf(id) < 0) blockIds.push(id);
      } catch (e) {}
    }
    return blockIds;
  }

  var selectionTimer = null;
  document.addEventListener('selectionchange', function () {
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(function () {
      var sel = window.getSelection && window.getSelection();
      var text = sel ? String(sel.toString()) : '';
      var blockIds = [];
      if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
        lastRange = sel.getRangeAt(0).cloneRange();
        blockIds = collectBlockIds(lastRange);
      } else {
        clearOverlayMarks();
      }
      post({ type: 'selection', text: text, blockIds: blockIds });
    }, 150);
  });

  var scrollTimer = null;
  var scrollActivityPosted = false;
  window.addEventListener('scroll', function () {
    // Leading-edge activity signal (~90ms throttle) drives the page chrome
    // fade; the trailing debounced scroll below persists the position.
    if (!scrollActivityPosted) {
      scrollActivityPosted = true;
      setTimeout(function () { scrollActivityPosted = false; }, 90);
      post({ type: 'scrollActivity', offset: window.scrollY || window.pageYOffset || 0 });
    }
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(function () {
      post({ type: 'scroll', offset: window.scrollY || window.pageYOffset || 0 });
    }, 150);
  }, { passive: true });

  document.addEventListener('click', function (event) {
    var target = event.target;
    while (target && target !== document.body) {
      if (target.getAttribute && target.getAttribute('data-clacko-src')) break;
      target = target.parentNode;
    }
    if (target && target.getAttribute && target.getAttribute('data-clacko-src')) {
      event.preventDefault();
      clearSelection();
      var path = target.getAttribute('data-clacko-src');
      var kind = target.getAttribute('data-kind') === 'whiteboard' ? 'whiteboard' : 'image';
      post({ type: 'imageRef', path: path, kind: kind });
      return;
    }

    var link = event.target && event.target.closest && event.target.closest('a[href]');
    if (link) {
      var href = link.getAttribute('href') || '';
      var scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href);
      var isExternal = !!scheme && scheme[1].toLowerCase() !== 'file';
      if (isExternal) {
        event.preventDefault();
        if (window.ReactNativeWebView) {
          post({ type: 'external', url: link.href });
        } else {
          window.open(link.href, '_blank', 'noopener,noreferrer');
        }
      } else if (href && href.charAt(0) !== '#') {
        // Relative / workspace / file: paths are opened by the host, which
        // knows the current document path and resolves against it.
        event.preventDefault();
        post({ type: 'openFile', href: href });
      }
    }
  });

  function setImageRef(path) {
    var all = document.querySelectorAll('.clacko-media[data-clacko-src]');
    all.forEach(function (el) {
      var on = !!path && el.getAttribute('data-clacko-src') === path;
      el.classList.toggle('clacko-ref-selected', on);
    });
  }

  function flash() {
    if (!flashWrap) return;
    flashWrap.classList.remove('clacko-doc-flash');
    void flashWrap.offsetWidth;
    flashWrap.classList.add('clacko-doc-flash');
    setTimeout(function () { flashWrap.classList.remove('clacko-doc-flash'); }, 1300);
  }

  function restoreScroll(offset) {
    window.scrollTo(0, offset || 0);
  }

  function scrollToHeading(index) {
    var hs = document.querySelectorAll('h1, h2, h3, h4, h5, h6');
    var target = hs[index];
    if (target && target.scrollIntoView) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function replaceAsset(path, html) {
    if (!path) return false;
    var targets = document.querySelectorAll('.clacko-media-loading[data-clacko-src], img[src^="clacko-file:"]');
    var replaced = false;
    targets.forEach(function (target) {
      var elPath = target.getAttribute('data-clacko-src');
      if (!elPath && target.tagName === 'IMG') {
        var src = target.getAttribute('src') || '';
        if (src.indexOf('clacko-file:') === 0) elPath = src.slice('clacko-file:'.length);
      }
      if (elPath !== path) return;
      if (target.tagName === 'IMG') {
        target.outerHTML = html;
        replaced = true;
        return;
      }
      var parser = document.createElement('template');
      parser.innerHTML = html || '';
      var replacement = parser.content.firstElementChild;
      if (!replacement) return;
      target.replaceWith(replacement);
      replaced = true;
    });
    return replaced;
  }

  function replacePlantUml(id, html) {
    if (!id) return false;
    var target = document.querySelector('[data-clacko-plantuml-id="' + id.replace(/"/g, '\\"') + '"]');
    if (!target) return false;
    var parser = document.createElement('template');
    parser.innerHTML = html || '';
    var replacement = parser.content.firstElementChild;
    if (!replacement) return false;
    target.replaceWith(replacement);
    return true;
  }

  function markWorking() {
    var sel = window.getSelection && window.getSelection();
    try {
      var range = (!sel || sel.isCollapsed || sel.rangeCount === 0) ? lastRange : sel.getRangeAt(0);
      if (!range || range.collapsed) return;
      clearOverlayMarks();
      var mark = document.createElement('mark');
      mark.className = 'clacko-ai-working';
      range.surroundContents(mark);
      lastRange = null;
      if (sel && sel.removeAllRanges) sel.removeAllRanges();
    } catch (e) {}
  }

  function clearWorking() {
    var marks = document.querySelectorAll('mark.clacko-ai-working');
    marks.forEach(function (m) {
      var parent = m.parentNode;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
    });
    lastRange = null;
  }

  function markChangedBlocks(sigs) {
    if (!root) return;
    var want = {};
    (sigs || []).forEach(function (s) { want[s] = true; });
    var sigOf = function (el) {
      var tag = (el.tagName || 'text').toLowerCase();
      var text = (el.textContent || '')
        .replace(/\\u00a0/g, ' ')
        .replace(/\\s+/g, '')
        .toLowerCase();
      return tag + '\\u0000' + text;
    };
    var kids = root.children;
    var count = 0;
    for (var i = 0; i < kids.length; i++) {
      if (want[sigOf(kids[i])]) { kids[i].classList.add('clacko-changed'); count++; }
      else kids[i].classList.remove('clacko-changed');
    }
    post({ type: 'changedBlocks', count: count });
  }

  var changedCursor = -1;
  function jumpToChangedBlock(direction) {
    var marked = document.querySelectorAll('.clacko-changed');
    if (!marked || marked.length === 0) return;
    var step = direction === 'prev' ? -1 : 1;
    changedCursor = ((changedCursor + step) % marked.length + marked.length) % marked.length;
    var target = marked[changedCursor];
    if (!target) return;
    target.classList.remove('clacko-changed-pulse');
    void target.offsetWidth;
    target.classList.add('clacko-changed-pulse');
    if (target.scrollIntoView) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setTimeout(function () { target.classList.remove('clacko-changed-pulse'); }, 1400);
  }

  window.__clackoDocumentCommands = {
    clearSelection: clearSelection,
    setImageRef: setImageRef,
    flash: flash,
    restoreScroll: restoreScroll,
    scrollToHeading: scrollToHeading,
    replaceAsset: replaceAsset,
    replacePlantUml: replacePlantUml,
    markWorking: markWorking,
    clearWorking: clearWorking,
    markChangedBlocks: markChangedBlocks,
    jumpToChangedBlock: jumpToChangedBlock,
  };

  window.addEventListener('message', function (event) {
    var message = event.data;
    if (!message || message.type !== 'clacko-document-command') return;
    var command = window.__clackoDocumentCommands[message.command];
    if (typeof command !== 'function') return;
    if (message.command === 'replaceAsset') command(message.path, message.html);
    else if (message.command === 'replacePlantUml') command(message.id, message.html);
    else if (message.command === 'setImageRef') command(message.path || '');
    else if (message.command === 'restoreScroll' || message.command === 'scrollToHeading') command(message.value);
    else if (message.command === 'markChangedBlocks') command(message.value || []);
    else if (message.command === 'jumpToChangedBlock') command(message.direction || 'next');
    else command();
  });

  post({ type: 'ready' });
})();
`;

// Reading mode for ebooks: the text flows into columns one screen wide, and the
// shell scrolls horizontally, so a swipe turns the page instead of scrolling a
// long strip. Each column is a page, turned from the tap zones in the side
// margins so the horizontal swipe stays free for the tab pager.
const READER_CSS = `
  html, body { height: 100%; overflow: hidden; }
  /* One page occupies the screen. The page itself may scroll when a single
     block is taller than the viewport (a long poem, a big image). */
  #clacko-flash {
    height: 100vh;
    overflow: hidden;
  }
  #clacko-root.tiptap {
    height: 100vh;
    width: 100vw;
    max-width: none;
    margin: 0;
    box-sizing: border-box;
    padding: 20px 22px 28px;
    overflow-y: auto;
  }
  #clacko-root img { max-width: 100%; height: auto; }
  #clacko-reader-page {
    position: fixed;
    right: 12px;
    bottom: 10px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-family: -apple-system, sans-serif;
    color: #71717a;
    background: rgba(128, 128, 128, 0.14);
    pointer-events: none;
  }
  /* Tap zones: the host's own horizontal pager owns the swipe gesture, so a
     page turns on a tap in the side margins. */
  .clacko-reader-zone {
    position: fixed;
    top: 0;
    bottom: 0;
    width: 14%;
    z-index: 4;
  }
  #clacko-reader-prev { left: 0; }
  #clacko-reader-next { right: 0; }
`;

const READER_SCRIPT = `
  (function () {
    var flash = document.getElementById('clacko-flash');
    var root = document.getElementById('clacko-root');
    if (!flash || !root) return;

    // Laying out the whole book as one column flow makes every page turn cost
    // more as the reader advances. Instead, pack the top-level blocks into
    // pages once and keep only the current page in the document, so a turn is a
    // handful of DOM moves regardless of the book's size.
    var PAD_TOP = 20;
    var PAD_BOTTOM = 28;

    var label = document.createElement('div');
    label.id = 'clacko-reader-page';
    document.body.appendChild(label);

    var nodes = Array.prototype.slice.call(root.children);
    if (nodes.length === 0) return;

    var pages = [];
    var page = 0;
    var staging = null;

    function ensureStaging() {
      if (!staging) {
        staging = document.createElement('div');
        staging.className = 'tiptap';
        staging.setAttribute('aria-hidden', 'true');
        staging.style.position = 'absolute';
        staging.style.left = '-10000px';
        staging.style.top = '0';
        staging.style.visibility = 'hidden';
        staging.style.maxWidth = 'none';
        staging.style.boxSizing = 'border-box';
        staging.style.padding = PAD_TOP + 'px 22px ' + PAD_BOTTOM + 'px';
      }
      if (!staging.isConnected) document.body.appendChild(staging);
      staging.style.width = (flash.clientWidth || window.innerWidth) + 'px';
      return staging;
    }

    function blockHeight(node) {
      var style = window.getComputedStyle(node);
      var top = parseFloat(style.marginTop) || 0;
      var bottom = parseFloat(style.marginBottom) || 0;
      return node.getBoundingClientRect().height + top + bottom;
    }

    function paginate() {
      var box = ensureStaging();
      // Moving the nodes into the hidden column measures them with the real
      // typography; the reads below then share a single layout pass.
      for (var i = 0; i < nodes.length; i++) box.appendChild(nodes[i]);

      var budget = (flash.clientHeight || window.innerHeight) - PAD_TOP - PAD_BOTTOM;
      if (budget < 160) budget = 160;

      var list = [];
      var current = [];
      var used = 0;
      for (var j = 0; j < nodes.length; j++) {
        var height = blockHeight(nodes[j]);
        if (current.length > 0 && used + height > budget) {
          list.push(current);
          current = [];
          used = 0;
        }
        current.push(nodes[j]);
        used += height;
      }
      if (current.length > 0) list.push(current);
      pages = list.length > 0 ? list : [nodes.slice()];
      // Keep the rest of the book out of the layout tree; only the current page
      // and the few nodes being measured cost anything.
      staging.remove();
    }

    function show(index) {
      page = Math.min(pages.length - 1, Math.max(0, index));
      while (root.firstChild) root.removeChild(root.firstChild);
      var blocks = pages[page] || [];
      for (var i = 0; i < blocks.length; i++) root.appendChild(blocks[i]);
      root.scrollTop = 0;
      label.textContent = (page + 1) + ' / ' + pages.length;
    }

    function bind(id, delta) {
      var el = document.createElement('div');
      el.id = id;
      el.className = 'clacko-reader-zone';
      var last = 0;
      function turn(event) {
        if (event) {
          event.preventDefault();
          event.stopPropagation();
        }
        var now = Date.now();
        // One tap can arrive as pointerup and again as click.
        if (now - last < 120) return;
        last = now;
        show(page + delta);
      }
      if (window.PointerEvent) {
        el.addEventListener('pointerup', turn);
      } else {
        el.addEventListener('touchend', turn, { passive: false });
        el.addEventListener('click', turn);
      }
      document.body.appendChild(el);
    }

    bind('clacko-reader-prev', -1);
    bind('clacko-reader-next', 1);

    function relayout() {
      var keep = page;
      paginate();
      show(Math.min(keep, pages.length - 1));
    }

    relayout();
    window.addEventListener('resize', relayout);
    // Images change the height of their block once they decode.
    window.addEventListener('load', relayout);
    // Late font/image metrics change how much fits on a page.
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(relayout);
    }
  })();
`;

export function buildSharedDocumentHtml(
  contentHtml: string,
  theme: ThemeName = "light",
  reader = false,
): string {
  const pageBackground = theme === "dark" ? "#17171a" : "#fafafa";
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <meta name="clacko-shell" content="${SHARED_DOCUMENT_SHELL_VERSION}" />
  <style>
    html, body { margin: 0; padding: 0; background: #fafafa; -webkit-text-size-adjust: 100%; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 16px;
      line-height: 1.6;
      color: #0f172a;
      overflow-x: hidden;
      word-wrap: break-word;
    }
    #clacko-root {
      padding: 16px;
      min-height: 100vh;
      box-sizing: border-box;
      outline: none;
    }
    .clacko-empty-document {
      min-height: calc(100vh - 32px);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 14px;
      box-sizing: border-box;
      padding: 24px;
      color: #94a3b8;
      font-size: 14px;
      text-align: center;
    }
    .clacko-html-frame {
      width: 100%;
      overflow: hidden;
      margin: 0 auto;
    }
    iframe.clacko-html-doc {
      display: block;
      border: 0;
      transform-origin: top left;
      background: #ffffff;
    }
    .clacko-empty-action {
      appearance: none;
      padding: 5px 12px;
      border-radius: 999px;
      border: 1px solid rgba(128, 128, 128, 0.35);
      background: transparent;
      color: inherit;
      font-size: 13px;
      line-height: 1.2;
      font-weight: 500;
    }
    ${EDITOR_DOC_CSS}
    ${DOCUMENT_THEME_CSS[theme]}
    ${reader ? READER_CSS : ""}
    /* The native exporter injects html, body { background: #ffffff !important }
       so an offscreen page has paper under transparent areas. A two-element
       selector wins that cascade and keeps the exported page on the theme's
       own background. */
    html body { background: ${pageBackground} !important; }
  </style>
</head>
<body>
  <div id="clacko-flash">
    <div id="clacko-root" class="tiptap">${contentHtml}</div>
  </div>
  <script>${BRIDGE_SCRIPT.replace(/<\/script/gi, "<\\/script")}</script>
  ${reader ? `<script>${READER_SCRIPT}</script>` : ""}
</body>
</html>`;
}
