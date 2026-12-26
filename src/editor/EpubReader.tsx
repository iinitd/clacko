import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Asset } from "expo-asset";
import {
  makeDirectoryAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { appCacheRoot } from "../storage/app-paths";
import { useAnnotationStore } from "../stores/annotation-store";
import { useConnectionStore } from "../stores/connection-store";
import { useContentStore } from "../content/content-store";
import { useEditorStore } from "../stores/editor-store";
import { useFilesStore } from "../stores/files-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { useTheme, useThemedStyles, ThemeDefinition } from "../styles/use-appearance";
import { THEME } from "../styles/theme";
import { DocumentToc } from "./DocumentToc";
import { shareFileWithToast } from "./share-file";
import { bytesToBase64 } from "./resolve-doc-images";
import { TapSurface, hasNativeTapSurface } from "./tap-surface";
import type { BackendAttachment } from "../backend";

/**
 * EPUB reading uses epub.js inside a WebView: it renders the book's own XHTML
 * and CSS in a continuous vertical scroll (chapters stack, the reader browses
 * by scrolling) and keeps a CFI location.
 *
 * The page and epub.js are files on disk, but the book itself is handed over in
 * chunks after load: a file:// page cannot XHR another file, and inlining a
 * whole book into the HTML string is what killed the web view before. The chunks
 * are stitched into a Blob URL, which epub.js can open normally.
 */

// Typed as a number: Metro turns the asset into an id.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const READER_LIBRARY = require("../../assets/reader.epubjs") as number;
// epub.js expects JSZip as a global in the browser build; it is not bundled.
const READER_JSZIP = require("../../assets/jszip.epubjs") as number;

const CHUNK_SIZE = 32768;

// Bumped whenever the page script below changes. It names the cache folder, so
// a WebView can never come back with the previous page for the same book — the
// URL itself changes — and the page reports it so a device can be checked.
const PAGE_VERSION = 7;

const PAGE_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: #fafafa; }
    #viewer { position: absolute; inset: 0; }
  </style>
</head>
<body>
  <div id="viewer"></div>
  <script>
    // Kept apart from the reader: if the reader script fails to parse, this
    // listener still reports why instead of leaving an empty page.
    (function () {
      function post(payload) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
      window.addEventListener("error", function (event) {
        post({ type: "error", message: "script: " + (event && event.message ? event.message : "unknown") });
      });
      window.addEventListener("unhandledrejection", function (event) {
        var reason = event && event.reason;
        post({ type: "error", message: "rejected: " + (reason && reason.message ? reason.message : String(reason)) });
      });
    })();
  </script>
  <script src="./jszip.js"></script>
  <script src="./reader.js"></script>
  <script>
    (function () {
      function post(payload) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }

      var rendition = null;
      // False until the first display resolves and again while a book is being
      // rebuilt; relayout requests are ignored until a rendition is ready.
      var layoutReady = false;
      // The last place the book actually landed; a rebuild resumes here.
      var lastCfi = null;
      // The reader's own colours; the host injects the current theme after
      // load. Keeping a resolved pair here (rather than a dark flag) lets a
      // third theme reach the book without touching this script's logic.
      var pendingTheme = null;
      var chunks = [];
      // "paged" turns columns on a tap; "scroll" stacks chapters and scrolls.
      var MODE = __EPUB_MODE__;
      // Reported back so a device can be checked against the source.
      var PAGE_VERSION = __PAGE_VERSION__;
      // Typography overrides, baked in so the first page already has them.
      var TYPOGRAPHY = __EPUB_TYPOGRAPHY__;

      // Books carry their own leading, justification and size. A reader should
      // stay invisible, but not at the cost of a wall of double-spaced
      // justified Chinese text; these rules win with !important.
      function typographyCss(settings) {
        var size = Number(settings && settings.fontSize) || 17;
        var leading = Number(settings && settings.lineHeight) || 1.65;
        var align = settings && settings.align === "justify" ? "justify" : "left";
        // In em, so the spacing scales with the text size. The fallback matches
        // DEFAULT_EPUB_TYPOGRAPHY; the store fills the field on older installs.
        var spacing = settings && typeof settings.letterSpacing === "number"
          ? settings.letterSpacing
          : 0.04;
        return [
          "html, body { font-size: " + size + "px !important; }",
          "body { text-align: " + align + " !important; }",
          "body, body div, body p, body li, body dd, body blockquote { line-height: " + leading + " !important; letter-spacing: " + spacing + "em !important; }",
          "body p { margin: 0.55em 0 !important; text-indent: 2em !important; }",
          "body h1, body h2, body h3, body h4, body h5, body h6 { line-height: 1.3 !important; text-indent: 0 !important; }",
          "body img, body svg, body video { max-width: 100% !important; height: auto !important; }",
        ].join("\\n");
      }

      function injectTypography(contents) {
        try {
          var doc = contents && contents.document;
          if (!doc || !doc.head) return;
          var style = doc.getElementById("clacko-typography");
          if (!style) {
            style = doc.createElement("style");
            style.id = "clacko-typography";
            doc.head.appendChild(style);
          }
          style.textContent = typographyCss(TYPOGRAPHY);
        } catch (error) {
          // A view can be torn down mid-injection.
        }
      }

      // The page margin shrinks the host element itself. epub.js measures that
      // element's box, so an inset keeps the columns in step with the text;
      // padding would be counted as part of the box and overflow it.
      function applyViewerMargin() {
        var viewer = document.getElementById("viewer");
        if (!viewer) return;
        var margin = Math.max(0, Number(TYPOGRAPHY && TYPOGRAPHY.margin) || 0);
        viewer.style.left = margin + "px";
        viewer.style.right = margin + "px";
      }

      function viewerSize() {
        var viewer = document.getElementById("viewer");
        if (!viewer) return null;
        var rect = viewer.getBoundingClientRect();
        return { width: Math.max(80, rect.width), height: Math.max(80, rect.height) };
      }

      function applyTypography() {
        if (!rendition) return;
        try {
          var list = rendition.getContents();
          var views = Array.isArray(list) ? list : list ? [list] : [];
          views.forEach(injectTypography);
        } catch (error) {
          // Same as above: the contents list is transient.
        }
      }

      window.clackoApplyTypography = function (settings) {
        var next = settings || TYPOGRAPHY;
        if (JSON.stringify(next) === JSON.stringify(TYPOGRAPHY)) {
          TYPOGRAPHY = next;
          applyTypography();
          return;
        }
        TYPOGRAPHY = next;
        applyTypography();
        applyViewerMargin();
        // A new size, leading or margin changes the page count; re-display at
        // the same spot so the columns and the page number agree again.
        if (!rendition) return;
        try {
          var location = rendition.currentLocation();
          var cfi = location && location.start && location.start.cfi;
          var size = viewerSize();
          if (size && rendition.resize) rendition.resize(size.width, size.height);
          if (cfi) rendition.display(cfi);
        } catch (error) {
          // Keep the current page if the location is not ready yet.
        }
      };

      // The host view can change height without the window resizing (for
      // example the agent status card appears under the document card). In
      // paged mode the columns were laid out for the old height, so re-measure
      // and re-display at the same CFI; otherwise the last lines of a page are
      // clipped. Scrolled mode reflows by itself and needs nothing.
      window.clackoRelayout = function () {
        if (!rendition || !layoutReady || MODE !== "paged") return;
        try {
          var size = viewerSize();
          if (!size) return;
          var location = rendition.currentLocation();
          var cfi = location && location.start && location.start.cfi;
          if (rendition.resize) rendition.resize(size.width, size.height);
          if (cfi) rendition.display(cfi);
        } catch (error) {
          // Keep the current page if the location is not ready yet.
        }
      };

      window.clackoPdfChunk = function (base64) {
        chunks.push(base64);
      };

      window.clackoResume = null;

      window.clackoStart = function (cfi) {
        window.clackoResume = cfi || null;
      };

      window.clackoGoTo = function (target) {
        if (!rendition) return;
        try {
          rendition.display(target);
        } catch (error) {
          post({ type: "error", message: "goto: " + (error && error.message ? error.message : error) });
        }
      };

      window.clackoBookDone = function () {
        try {
          var binary = atob(chunks.join(""));
          chunks = [];
          var bytes = new Uint8Array(binary.length);
          for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
          // Hand epub.js the buffer directly: a blob URL cannot be fetched from a
          // file:// page (null origin), which left the book "opening" forever.
          start(bytes.buffer, window.clackoResume);
        } catch (error) {
        }
      };

      // epub.js already lays out one page beyond the visible column: after every
      // turn it enqueues a check() that appends the next section when the
      // readable window reaches its end. Do not raise that lookahead through
      // manager.update(). currentLocation() resets the lookahead on every
      // relocation, so an app-level override re-ran update() after every turn,
      // and update() destroys and re-displays section views. A tap that crossed
      // a section boundary then cleared views it was still waiting on, the
      // queue never drained, and every later turn waited behind it.

      var book = null;
      var bookBuffer = null;

      function openBook(input, resumeCfi) {
        try {
          layoutReady = false;
          book = ePub(input);
          applyViewerMargin();
          rendition = book.renderTo("viewer", MODE === "paged"
            ? { width: "100%", height: "100%", flow: "paginated", spread: "none" }
            : {
                width: "100%",
                height: "100%",
                flow: "scrolled-doc",
                manager: "continuous",
                spread: "none",
              });

          try {
            rendition.hooks.content.register(function (contents) {
              injectTypography(contents);
              watchTaps(contents);
            });
          } catch (error) {
            // The ready-time pass still styles the first chapter.
          }

          (resumeCfi ? rendition.display(resumeCfi) : rendition.display()).then(function () {
            rebuilding = false;
            layoutReady = true;
            post({ type: "ready" });
            if (pendingTheme) window.clackoApplyTheme(pendingTheme);
          }).catch(function (error) {
            rebuilding = false;
            post({ type: "error", message: "display: " + (error && error.message ? error.message : String(error)) });
          });

          rendition.on("relocated", function (location) {
            var start = (location && location.start) || {};
            lastCfi = start.cfi || lastCfi;
            if (MODE === "paged") {
              var displayed = start.displayed || {};
              post({
                type: "location",
                page: displayed.page || 1,
                total: displayed.total || 1,
                cfi: start.cfi || null,
              });
              return;
            }
            // A scrolling book has no page numbers: a section's own count
            // restarts as chapters load and unload, so report the section.
            var sections = book.spine && book.spine.spineItems ? book.spine.spineItems.length : 0;
            post({
              type: "location",
              page: (typeof start.index === "number" ? start.index : 0) + 1,
              total: sections || 1,
              cfi: start.cfi || null,
            });
          });

          book.loaded.navigation.then(function (navigation) {
            var items = [];
            function walk(entries, depth) {
              (entries || []).forEach(function (entry) {
                items.push({
                  label: entry.label || "",
                  href: entry.href || "",
                  level: depth,
                });
                walk(entry.subitems, depth + 1);
              });
            }
            walk(navigation.toc, 0);
            post({ type: "toc", items: items.slice(0, 400) });
          }).catch(function () {
            post({ type: "toc", items: [] });
          });
        } catch (error) {
          rebuilding = false;
          post({ type: "error", message: "open: " + (error && error.message ? error.message : error) });
        }
      }

      function start(input, resumeCfi) {
        bookBuffer = input;
        openBook(input, resumeCfi);
        // The strip outside the chapter iframe — the page margin — belongs to
        // this document, so taps there need the same handler.
        watchTaps({ window: window, document: document });

        // epub.js renders each spine item into its own iframe; the polling loop
        // below reads the selection from whichever one is current. Registered
        // once per page, not per rendition: a rebuild must not stack another.
        // Events inside the iframes proved unreliable, so also sample the
        // selection: one cheap read every 400ms while a book is open.
        var lastSelection = "";
        setInterval(function () {
          if (!rendition) return;
          var list = null;
          try {
            list = rendition.getContents();
          } catch (error) {
            // A rebuild can take the contents away mid-read.
            return;
          }
          if (!list) return;
          var views = Array.isArray(list) ? list : [list];
          // Registering here as well as in the content hook covers a view whose
          // hook ran before its document was in place. Idempotent per document.
          views.forEach(watchTaps);
          var text = "";
          views.forEach(function (contents) {
            try {
              var selection = contents.window.getSelection();
              var value = selection ? String(selection).trim() : "";
              if (value) text = value;
            } catch (error) {
              // A view can be mid-teardown.
            }
          });
          if (text && text !== lastSelection) {
            lastSelection = text;
            post({ type: "selection", text: text.slice(0, 600) });
          } else if (!text && lastSelection) {
            // Tell the host the passage is no longer selected, so the context
            // chip clears itself when the selection goes away — including when
            // a tap dismissed it.
            lastSelection = "";
            post({ type: "selection", text: "" });
          } else if (!text) {
            lastSelection = "";
          }
        }, 400);
      }

      window.clackoApplyTheme = function (colors) {
        pendingTheme = colors;
        document.body.style.background = colors.background;
        if (!rendition || !rendition.manager) return;
        try {
          rendition.themes.override("color", colors.text, true);
          rendition.themes.override("background", colors.background, true);
        } catch (error) {
          post({ type: "error", message: "theme: " + (error && error.message ? error.message : error) });
        }
      };

      // Taps that arrive while a page is still turning are queued instead of
      // dropped. On a long chapter a turn can take a moment, and dropping the
      // taps made the reader look frozen.
      var turnQueue = [];
      var turning = false;
      var rebuilding = false;

      // In a continuous book there are no discrete columns, so a tap moves
      // roughly one screen. A dragged scroll is left to the browser.
      function scrollByScreen(delta) {
        var manager = rendition && rendition.manager;
        if (!manager) return false;
        var scroller = manager.scroller;
        if (manager.settings && manager.settings.fullsize) {
          window.scrollBy(0, delta * Math.max(120, window.innerHeight * 0.9));
          return true;
        }
        if (!scroller || typeof scroller.scrollTop !== "number") return false;
        var step = Math.max(120, (scroller.clientHeight || 0) * 0.9);
        scroller.scrollTop += delta * step;
        return true;
      }

      function handOff() {
        turning = false;
        var queued = turnQueue.shift();
        if (queued !== undefined) runTurn(queued);
      }

      // epub.js runs displays one at a time through its own queue, so a task
      // that never settles leaves every later turn waiting behind it: taps keep
      // arriving and the page never changes. A turn still pending after a second
      // is either a slow section or that stall. Probing the queue tells them
      // apart — a live queue still runs the probe; a stalled one does not.
      function watchStall(isDone, abandon, attempt) {
        if (isDone()) return;
        var current = rendition;
        var drained = false;
        try {
          if (current && current.q && typeof current.q.enqueue === "function") {
            current.q.enqueue(function () { drained = true; });
          } else {
            drained = true;
          }
        } catch (error) {
          drained = true;
        }
        setTimeout(function () {
          if (isDone() || rendition !== current) return;
          if (drained) {
            // The queue still runs, so this is a slow section, not a stall.
            // Keep waiting, and past the probes let the next tap try again
            // instead of leaving the turn guard closed for good.
            if (attempt < 2) {
              watchStall(isDone, abandon, attempt + 1);
              return;
            }
            abandon();
            return;
          }
          rebuildAt(lastCfi);
        }, 600 + attempt * 400);
      }

      // Throw the stalled rendition away and start a fresh one from the same
      // book at the last page that actually landed. The book bytes are kept, so
      // this costs a re-layout, not a re-read of the file.
      function rebuildAt(cfi) {
        if (rebuilding || !bookBuffer) return;
        rebuilding = true;
        turnQueue = [];
        turning = false;
        post({ type: "diag", message: "turn queue stalled; rebuilding the page" });
        try {
          if (rendition) rendition.destroy();
        } catch (error) {
          // A stalled rendition can fail to tear itself down.
        }
        var viewer = document.getElementById("viewer");
        if (viewer) viewer.innerHTML = "";
        rendition = null;
        openBook(bookBuffer, cfi);
      }

      function runTurn(delta) {
        turning = true;
        var owner = rendition;
        var startedAt = Date.now();
        var before = lastCfi;
        var settled = false;
        function isDone() { return settled; }
        function settle() {
          if (settled) return;
          settled = true;
          var took = Date.now() - startedAt;
          if (took > 1200) post({ type: "diag", message: "turn took " + took + "ms" });
          // The turn resolved without moving the location: the reader accepted
          // it and did nothing, which is the difference between "slow" and
          // "paging is broken". Checked a beat later, because the location is
          // reported just after the promise settles.
          setTimeout(function () {
            if (lastCfi === before && rendition === owner) {
              post({ type: "diag", message: "turn moved nothing" });
            }
          }, 400);
          // A rebuilt rendition has its own queue; a turn from the old one must
          // not hand off into it.
          if (rendition === owner) handOff();
        }
        // Give the guard back without waiting for the turn: the reader may still
        // finish it in the background, but it must not be handed off twice.
        function abandon() {
          if (settled) return;
          settled = true;
          turning = false;
          var queued = turnQueue.shift();
          if (queued !== undefined) runTurn(queued);
        }
        try {
          var moved = delta > 0 ? rendition.next() : rendition.prev();
          if (moved && moved.then) moved.then(settle, settle);
          else settle();
        } catch (error) {
          settle();
          post({ type: "error", message: "turn: " + (error && error.message ? error.message : error) });
        }
        // Fast turns never reach the probe: only a turn that is still pending
        // after this delay is checked for a stalled queue.
        setTimeout(function () { watchStall(isDone, abandon, 0); }, 900);
      }

      window.clackoPdfTurn = function (delta) {
        if (MODE !== "paged" && scrollByScreen(delta)) return;
        if (!rendition || !rendition.manager || rebuilding) {
          post({ type: "diag", message: "turn ignored: " + (rebuilding ? "rebuilding" : "no rendition") });
          return;
        }
        if (turning) {
          // At most two queued taps: a burst should advance a page or two, not
          // run for seconds after the reader stopped.
          if (turnQueue.length < 2) turnQueue.push(delta);
          return;
        }
        runTurn(delta);
      };

      // Taps are also read from the page itself, so paging and text selection
      // live in the same layer. On the iOS WebView this never fired (the page
      // reported its version and zero taps), so the strips drawn over the
      // WebView by the host are what actually page there; this path stays for a
      // platform whose frames do deliver touch events.
      var TAP_SLOP = 8;
      var TAP_MS = 500;

      function selectedText(win) {
        try {
          var selection = win.getSelection();
          return selection ? String(selection).trim() : "";
        } catch (error) {
          return "";
        }
      }

      function clearSelectedText(win) {
        try {
          var selection = win.getSelection();
          if (selection) selection.removeAllRanges();
        } catch (error) {
          // A view can be mid-teardown.
        }
      }

      function sideFor(x) {
        var width = window.innerWidth || document.documentElement.clientWidth || 0;
        if (!width) return 0;
        // The whole page pages, not just the outer strips: the left third goes
        // back and everything to its right goes forward. Links and a tap on a
        // selection are filtered before this is reached.
        return x < width * 0.33 ? -1 : 1;
      }

      function isLink(target) {
        try {
          return !!(target && target.closest && target.closest("a"));
        } catch (error) {
          return false;
        }
      }

      function watchTaps(contents) {
        try {
          registerTaps(contents);
        } catch (error) {
          // A frame whose document is out of reach simply keeps no taps.
        }
      }

      // Which trigger actually delivered a tap, reported once so the log says
      // whether frames hand touch events to the reader at all.
      var tapPath = "";

      function noteTapPath(path) {
        if (tapPath) return;
        tapPath = path;
        post({ type: "diag", message: "tap via " + path });
      }

      // Chapters render in their own iframe; a tap has to be measured against
      // the page, not the chapter's own box.
      function pageX(win, x) {
        try {
          var frame = win.frameElement;
          if (frame) return frame.getBoundingClientRect().left + x;
        } catch (error) {
          // Fall through to the unadjusted coordinate.
        }
        return x;
      }

      function turnFromTap(win, x, path) {
        // The host's native surface may report the same press as well.
        if (Date.now() - lastTapAt < 120) return;
        lastTapAt = Date.now();
        var side = sideFor(pageX(win, x));
        if (!side) return;
        noteTapPath(path);
        post({ type: "tap", delta: side });
        window.clackoPdfTurn(side);
      }

      function registerTaps(contents) {
        var win = contents && contents.window;
        var doc = contents && contents.document;
        if (!win || !doc || doc.__clackoTaps) return;
        doc.__clackoTaps = true;

        var startX = 0;
        var startY = 0;
        var startedAt = 0;
        // True until a touch proves to be a tap on text rather than a drag,
        // a link, or the gesture that selects a passage.
        var ignore = true;
        var hadSelection = false;
        // Set by the first completed touch in this document. A tap that never
        // finishes (no touchend) therefore still falls through to the click
        // path below, so a WebView that withholds one of the two events cannot
        // leave the reader unable to turn at all.
        var sawTouch = false;

        doc.addEventListener("touchstart", function (event) {
          var touch = event.touches && event.touches.length === 1 ? event.touches[0] : null;
          ignore = !touch || isLink(event.target);
          if (ignore) return;
          startX = touch.clientX;
          startY = touch.clientY;
          startedAt = Date.now();
          // A tap that dismisses a selection is not a page turn either.
          hadSelection = !!selectedText(win);
        }, true);

        doc.addEventListener("touchmove", function (event) {
          if (ignore) return;
          var touch = event.touches && event.touches[0];
          if (!touch) {
            ignore = true;
            return;
          }
          if (Math.abs(touch.clientX - startX) > TAP_SLOP || Math.abs(touch.clientY - startY) > TAP_SLOP) {
            ignore = true;
          }
        }, true);

        doc.addEventListener("touchcancel", function () { ignore = true; }, true);

        doc.addEventListener("touchend", function (event) {
          if (ignore) return;
          ignore = true;
          // A completed touch sequence proves this document delivers touch
          // events, so the click that follows must not count as a second tap.
          sawTouch = true;
          if (Date.now() - startedAt > TAP_MS) return;
          var touch = event.changedTouches && event.changedTouches[0];
          if (!touch) return;
          // A tap on a selection dismisses it and does nothing else. The next
          // tap pages, so a selection the reader failed to clear can never
          // leave the book unable to turn.
          if (hadSelection) {
            clearSelectedText(win);
            return;
          }
          turnFromTap(win, touch.clientX, "touch");
        }, true);

        // Fallback only: a drag fires no click and a selection leaves the text
        // selected, so the same guards hold. Once a touch arrives in this
        // document the click path stays off, so no tap is ever counted twice.
        doc.addEventListener("click", function (event) {
          if (sawTouch || isLink(event.target)) return;
          if (selectedText(win)) {
            clearSelectedText(win);
            return;
          }
          turnFromTap(win, event.clientX, "click");
        }, true);
      }

      function contentsList() {
        if (!rendition) return [];
        var contents = null;
        try {
          contents = rendition.getContents();
        } catch (error) {
          return [];
        }
        if (!contents) return [];
        return Array.isArray(contents) ? contents : [contents];
      }

      function hasAnySelection() {
        var list = contentsList();
        for (var i = 0; i < list.length; i += 1) {
          var view = list[i];
          if (view && view.window && selectedText(view.window)) return true;
        }
        return false;
      }

      window.clackoClearSelection = function () {
        contentsList().forEach(function (view) {
          if (view && view.window) clearSelectedText(view.window);
        });
      };

      // The host's native tap surface reports the point instead of the event:
      // iOS delivers no touch events to the chapter frames, and a recogniser
      // that does not cancel touches is the only way to keep selection working.
      var lastTapAt = 0;

      window.clackoTapAt = function (x, y) {
        var now = Date.now();
        // A native tap and the page's own listener can both report the same
        // press; only one of them may turn the page.
        if (now - lastTapAt < 120) return;
        lastTapAt = now;

        var frame = null;
        try {
          frame = document.elementFromPoint(x, y);
        } catch (error) {
          frame = null;
        }
        var win = window;
        var target = frame;
        if (frame && frame.tagName === "IFRAME") {
          try {
            var inner = frame.contentDocument;
            var rect = frame.getBoundingClientRect();
            win = frame.contentWindow;
            target = inner ? inner.elementFromPoint(x - rect.left, y - rect.top) : null;
          } catch (error) {
            target = null;
          }
        }
        // A link belongs to the book: let the web view follow it.
        if (isLink(target)) return;
        // A tap on a selection dismisses it; the next tap pages.
        if (hasAnySelection()) {
          window.clackoClearSelection();
          return;
        }
        var side = sideFor(x);
        post({ type: "tap", delta: side });
        window.clackoPdfTurn(side);
      };

      post({ type: "ready-for-book", v: PAGE_VERSION });
    })();
  </script>
</body>
</html>`;

const POSITIONS_KEY = "clacko.epub.positions";

async function readPosition(path: string): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(POSITIONS_KEY);
    if (!raw) return null;
    const positions = JSON.parse(raw) as Record<string, string>;
    return positions[path] ?? null;
  } catch {
    return null;
  }
}

async function writePosition(path: string, cfi: string): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(POSITIONS_KEY);
    const positions = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    positions[path] = cfi;
    // Keep the map from growing without bound as books come and go.
    const entries = Object.entries(positions).slice(-200);
    await AsyncStorage.setItem(POSITIONS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Losing a bookmark is not worth interrupting reading.
  }
}

function cacheDirectory(path: string, size: number): string {
  return `${appCacheRoot()}/epub/v${PAGE_VERSION}/${path.replace(/[^a-zA-Z0-9._-]/g, "_")}-${size}`;
}

function fileUri(path: string): string {
  return path.startsWith("file://") ? path : `file://${path}`;
}

export function EpubReader() {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const path = useContentStore((state) => state.active.path);
  const cwd = useFilesStore((state) => state.cwd);
  const client = useConnectionStore((state) => state.client);
  const readingTheme = useTheme().palette.epub;
  const webviewRef = useRef<WebView>(null);
  // The WebView's box can change without a window resize (the agent status
  // card under the document, the keyboard). Paged EPUB columns are laid out
  // for the old height, so ask the page to re-measure and re-display at the
  // same CFI once the new size settles.
  const lastBookLayoutRef = useRef<{ width: number; height: number } | null>(null);
  const relayoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleBookLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width < 1 || height < 1) return;
    const previous = lastBookLayoutRef.current;
    lastBookLayoutRef.current = { width, height };
    if (!previous) return;
    if (Math.abs(previous.width - width) < 0.5 && Math.abs(previous.height - height) < 0.5) {
      return;
    }
    if (relayoutTimerRef.current) clearTimeout(relayoutTimerRef.current);
    relayoutTimerRef.current = setTimeout(() => {
      relayoutTimerRef.current = null;
      webviewRef.current?.injectJavaScript(
        "window.clackoRelayout && window.clackoRelayout(); true;",
      );
    }, 120);
  }, []);
  useEffect(
    () => () => {
      if (relayoutTimerRef.current) clearTimeout(relayoutTimerRef.current);
    },
    [],
  );
  const bookRef = useRef<string | null>(null);
  const resumeRef = useRef<string | null>(null);
  const pathRef = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sentRef = useRef(false);
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(1);
  const [selection, setSelection] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [toc, setToc] = useState<Array<{ label: string; href: string; level: number }>>([]);
  // Which page script is actually running, and how many taps it has reported.
  // Shown in the page pill in development so a device can be checked at a glance.
  const [pageVersion, setPageVersion] = useState<number | null>(null);
  const [tapCount, setTapCount] = useState(0);
  const tocOpen = useEditorStore((state) => state.tocOpen);
  const setTocOpen = useEditorStore((state) => state.setTocOpen);
  const title = useEditorStore((state) => state.documentTitle);

  // DocumentToc works on flat headings with an index; the book's navigation is
  // already flat after the page flattens it.
  const headings = useMemo(
    () =>
      toc.map((item, index) => ({
        index,
        text: item.label,
        level: item.level + 1,
      })),
    [toc],
  );

  const handleChapterSelect = useCallback(
    (index: number) => {
      setTocOpen(false);
      const item = toc[index];
      if (!item) return;
      webviewRef.current?.injectJavaScript(
        `window.clackoGoTo(${JSON.stringify(item.href)}); true;`,
      );
    },
    [toc],
  );

  const readingMode = usePreferencesStore((state) => state.readingMode);
  const typography = usePreferencesStore((state) => state.epubTypography);
  // Set when the page reports a tap, cleared when it reports where it landed.
  const tapRef = useRef(0);
  const stallRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The last place the page reported; a reload resumes there.
  const lastCfiRef = useRef<string | null>(null);
  // Taps since the page last reported, and how many of those have gone
  // unanswered overall. A reload is the last resort, so it needs a burst that
  // produced nothing and a page that had several seconds to recover.
  const pendingTapsRef = useRef(0);
  const deadTapsRef = useRef(0);
  const reloadsRef = useRef(0);
  // The page turns itself on a tap; this only keeps the stall watchdog fed and
  // makes the tap visible in the log.
  const noteTurn = useCallback((delta: number) => {
    tapRef.current = Date.now();
    pendingTapsRef.current += 1;
    setTapCount((count) => count + 1);
    console.log("[epub] tap", delta > 0 ? "next" : "prev");
    if (stallRef.current) clearTimeout(stallRef.current);
    stallRef.current = setTimeout(() => {
      const dead = pendingTapsRef.current;
      pendingTapsRef.current = 0;
      deadTapsRef.current += dead;
      console.log(`[epub] turn stalled: ${dead} tap(s), no location after 5s`);
      // The page rebuilds its own rendition when the reader's queue stalls. A
      // page that cannot answer at all has wedged its script, and only a reload
      // clears that; one reload per burst, and never a third in a row.
      if (deadTapsRef.current < 3 || reloadsRef.current >= 2) return;
      reloadsRef.current += 1;
      deadTapsRef.current = 0;
      resumeRef.current = lastCfiRef.current;
      sentRef.current = false;
      console.log("[epub] reloading a stalled reader", lastCfiRef.current ?? "(from the start)");
      webviewRef.current?.reload();
    }, 5000);
  }, []);
  const polishAnnotation = useAnnotationStore((state) => state.polishAnnotation);
  const sendComment = useAnnotationStore((state) => state.sendComment);
  const setCommentBridge = useEditorStore((state) => state.setCommentBridge);

  // A tap anywhere on the page pages it. On iOS the tap comes from the native
  // surface (the chapter frames deliver no touch events to the page script, and
  // a recogniser that leaves the touch alone keeps selection working); the page
  // then decides direction, links and selection from the point.
  const handleTap = useCallback((event: { nativeEvent: { x: number; y: number } }) => {
    const { x, y } = event.nativeEvent;
    webviewRef.current?.injectJavaScript(`window.clackoTapAt(${x}, ${y}); true;`);
  }, []);

  useEffect(() => {
    pathRef.current = path ?? null;
  }, [path]);

  useEffect(() => {
    if (!path || !cwd || !client) return;
    let cancelled = false;
    bookRef.current = null;
    sentRef.current = false;
    setUri(null);
    setError(null);
    setReady(false);

    void (async () => {
      const file = await client.readFile(cwd, path);
      const raw = await bytesToBase64(file.bytes);
      const base64 = raw.startsWith("data:") ? raw.slice(raw.indexOf(",") + 1) : raw;
      if (cancelled) return;
      bookRef.current = base64;
      resumeRef.current = await readPosition(path);

      const directory = cacheDirectory(path, file.size);
      await makeDirectoryAsync(directory, { intermediates: true }).catch(() => {});

      const library = Asset.fromModule(READER_LIBRARY);
      if (!library.localUri) await library.downloadAsync();
      if (!library.localUri) throw new Error("The reader library is unavailable.");
      await writeAsStringAsync(`${directory}/reader.js`, await readAsStringAsync(library.localUri));

      const jszip = Asset.fromModule(READER_JSZIP);
      if (!jszip.localUri) await jszip.downloadAsync();
      if (!jszip.localUri) throw new Error("The archive library is unavailable.");
      await writeAsStringAsync(`${directory}/jszip.js`, await readAsStringAsync(jszip.localUri));
      await writeAsStringAsync(
        `${directory}/index.html`,
        PAGE_HTML
          .split("__EPUB_MODE__").join(JSON.stringify(readingMode))
          .split("__PAGE_VERSION__").join(String(PAGE_VERSION))
          // Only numbers and a fixed alignment word here, but escape anyway so
          // the value can never close the inline script.
          .split("__EPUB_TYPOGRAPHY__").join(
            JSON.stringify(typography).replace(/</g, "\\u003c"),
          ),
      );

      if (!cancelled) setUri(fileUri(`${directory}/index.html`));
    })().catch((failure: unknown) => {
      if (cancelled) return;
      setError(failure instanceof Error ? failure.message : "Could not open this book.");
    });

    return () => {
      cancelled = true;
    };
  }, [path, cwd, client, readingMode]);

  const sendBook = useCallback(() => {
    const base64 = bookRef.current;
    if (!base64 || sentRef.current) return;
    sentRef.current = true;
    webviewRef.current?.injectJavaScript(
      `window.clackoStart(${JSON.stringify(resumeRef.current ?? "")}); true;`,
    );
    for (let start = 0; start < base64.length; start += CHUNK_SIZE) {
      const chunk = base64.slice(start, start + CHUNK_SIZE);
      webviewRef.current?.injectJavaScript(`window.clackoPdfChunk(${JSON.stringify(chunk)}); true;`);
    }
    webviewRef.current?.injectJavaScript("window.clackoBookDone(); true;");
  }, []);

  useEffect(() => {
    if (!ready) return;
    webviewRef.current?.injectJavaScript(
      `window.clackoApplyTheme(${JSON.stringify(readingTheme)}); true;`,
    );
  }, [readingTheme, ready]);

  // Changing the size, leading, alignment or margins re-injects the override
  // and lets the reader re-paginate at the current position.
  useEffect(() => {
    if (!ready) return;
    webviewRef.current?.injectJavaScript(
      `window.clackoApplyTypography(${JSON.stringify(typography)}); true;`,
    );
  }, [ready, typography]);

  const clearSelection = useCallback(() => {
    setSelection(null);
    webviewRef.current?.injectJavaScript("window.clackoClearSelection(); true;");
  }, []);

  useEffect(() => {
    setCommentBridge({
      selectionText: selection,
      onSend: async (comment: string, attachments?: BackendAttachment[]) => {
        const text = selection;
        clearSelection();
        if (!text) {
          await sendComment(comment.trim(), null, attachments);
          return;
        }
        await polishAnnotation(
          {
            id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            from: 0,
            to: 0,
            highlightedText: text,
            blockIds: [],
            comment: comment.trim(),
            status: "pending",
          },
          attachments,
        );
      },
      onClearSelection: selection ? clearSelection : undefined,
    });
    return () => setCommentBridge(null);
  }, [clearSelection, polishAnnotation, selection, sendComment, setCommentBridge]);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const message = JSON.parse(event.nativeEvent.data) as {
        type?: string;
        page?: number;
        total?: number;
        cfi?: string;
        delta?: number;
        v?: number;
        items?: Array<{ label: string; href: string; level: number }>;
        text?: string;
        message?: string;
      };
      if (message.type === "ready-for-book") {
        setPageVersion(message.v ?? null);
        sendBook();
        return;
      }
      if (message.type === "tap") {
        // The page turned itself; this only tracks where the tap went.
        noteTurn(message.delta ?? 0);
        return;
      }
      if (message.type === "diag") {
        // Timing notes from the page, e.g. a page turn that took a while.
        console.log("[epub] diag", message.message ?? "");
        return;
      }
      if (message.type === "toc") {
        setToc(message.items ?? []);
        return;
      }
      if (message.type === "location") {
        const startedAt = tapRef.current;
        tapRef.current = 0;
        pendingTapsRef.current = 0;
        deadTapsRef.current = 0;
        reloadsRef.current = 0;
        lastCfiRef.current = message.cfi ?? lastCfiRef.current;
        if (stallRef.current) {
          clearTimeout(stallRef.current);
          stallRef.current = null;
        }
        console.log("[epub] location", message.page, message.total, startedAt ? `${Date.now() - startedAt}ms after tap` : "");
        setPage(message.page ?? 1);
        setTotal(message.total ?? 1);
        setReady(true);
        if (pathRef.current && message.cfi) {
          const cfi = message.cfi;
          const key = pathRef.current;
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(() => void writePosition(key, cfi), 800);
        }
      } else if (message.type === "selection") {
        setSelection(message.text?.trim() ? message.text.trim() : null);
      } else if (message.type === "ready") {
        setReady(true);
      } else if (message.type === "error") {
        setError(message.message ?? "Could not open this book.");
      }
    } catch {
      // A malformed message must not break reading.
    }
  }, [noteTurn, sendBook]);

  if (error) {
    return (
      <View style={styles.center}>
        <Text style={styles.error}>{error}</Text>
      </View>
    );
  }
  if (!uri) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={theme.colors.textMuted} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {tocOpen ? (
        <Pressable style={styles.tocOverlay} onPress={() => setTocOpen(false)}>
          <View style={styles.tocScrim} />
        </Pressable>
      ) : null}
      <DocumentToc
        title={title ?? ""}
        headings={headings}
        open={tocOpen}
        onToggle={() => setTocOpen(!tocOpen)}
        onSelect={handleChapterSelect}
        onShare={() => shareFileWithToast(cwd, path ?? "")}
      />
      <TapSurface style={styles.webview} {...(hasNativeTapSurface ? { onTap: handleTap } : {})}>
        <WebView
          ref={webviewRef}
          style={styles.webview}
          source={{ uri }}
          originWhitelist={["*"]}
          allowFileAccess
          allowFileAccessFromFileURLs
          allowUniversalAccessFromFileURLs
          allowingReadAccessToURL={uri.slice(0, uri.lastIndexOf("/"))}
          onContentProcessDidTerminate={() => console.log("[epub] process terminated")}
          onError={(event) => console.log("[epub] load error", event.nativeEvent.description)}
          onLayout={handleBookLayout}
          onScroll={(event) =>
            useEditorStore.getState().reportDocumentScroll(event.nativeEvent.contentOffset.y)
          }
          onMessage={onMessage}
          javaScriptEnabled
        />
      </TapSurface>
      <View pointerEvents="none" style={styles.pagePill}>
        <Text style={styles.pageText}>
          {page} / {total}
          {__DEV__ ? ` · v${pageVersion ?? "?"} t${tapCount}` : ""}
        </Text>
      </View>

    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: { flex: 1 },
  webview: {
    flex: 1,
    backgroundColor: theme.colors.background,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    overflow: "hidden",
  },
  tocOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 19,
  },
  tocScrim: {
    flex: 1,
    borderRadius: 18,
    backgroundColor: theme.colors.overlaySoft,
    opacity: 0.65,
  },
  pagePill: {
    position: "absolute",
    right: 12,
    bottom: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(128,128,128,0.16)",
  },
  pageText: { fontSize: 11, color: theme.colors.textMuted },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  error: { fontSize: 14, color: theme.colors.textMuted, textAlign: "center" },
});
