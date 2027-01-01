import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { THEME } from "../styles/theme";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

const MAX_HTML_CHARS = 30_000;
const MAX_HEIGHT = 560;
// Measure the body's own border box, not documentElement.scrollHeight: the
// root element is at least as tall as the WebView viewport, so using it made
// the card keep its initial (taller) height and left blank space underneath
// shorter content.
const MEASURE_SCRIPT = `(function(){function send(){try{var body=document.body;var h=body.getBoundingClientRect().height;var padBottom=parseFloat(getComputedStyle(body).paddingBottom||"0")||0;for(var i=0;i<body.children.length;i++){var r=body.children[i].getBoundingClientRect();if(r.height>0)h=Math.max(h,r.bottom+padBottom);}window.ReactNativeWebView.postMessage(JSON.stringify({type:"clacko-ui-height",height:Math.ceil(h)}));}catch(e){}}send();setTimeout(send,80);setTimeout(send,260);})();true;`;

function clampHeight(value: number): number {
  return Math.max(48, Math.min(MAX_HEIGHT, Math.ceil(value)));
}

/** Strip active content and network-bearing markup from model HTML. */
function sanitizeHtml(raw: string): string {
  let html = raw.slice(0, MAX_HTML_CHARS);
  // Keep style tags out of the body extraction below when the model sent a whole document.
  const styles: string[] = [];
  html = html.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, (match) => {
    styles.push(
      match
        .replace(/@import[^;]+;?/gi, "")
        .replace(/expression\s*\(/gi, "(")
        .replace(/javascript\s*:/gi, ""),
    );
    return "";
  });
  const body = html.match(/<body[^>]*>([\s\S]*?)<\/body\s*>/i);
  if (body) html = body[1] ?? "";
  html = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<(iframe|object|embed|form|textarea|select|button|input|meta|link|base)\b[^>]*\/?>(?:[\s\S]*?<\/\1\s*>)?/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s((?:xlink:)?href|src|action|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (whole, attr: string, value: string) => {
      const unquoted = value.replace(/^["']|["']$/g, "").trim();
      const lower = unquoted.toLowerCase();
      if (
        lower.startsWith("javascript:") ||
        lower.startsWith("vbscript:") ||
        lower.startsWith("data:text/html")
      ) {
        return "";
      }
      const name = attr.toLowerCase();
      if (name.endsWith("href")) {
        // Internal SVG references (<use href="#sheep">, paint servers) must
        // survive sanitizing; links and remote URLs still do not navigate.
        return unquoted.startsWith("#") ? whole : "";
      }
      return whole;
    })
    .replace(/<a\b[^>]*>/gi, "<span>")
    .replace(/<\/a\s*>/gi, "</span>");
  return `${styles.join("\n")}${html}`;
}

function buildDocument(rawHtml: string, theme: ThemeDefinition, embedded: boolean): string {
  const sanitized = sanitizeHtml(rawHtml);
  const dark = theme.mode === "dark";
  const baseCss = `
    :root { color-scheme: ${dark ? "dark" : "light"}; }
    html, body { margin: 0; padding: 0; background: transparent; }
    body {
      box-sizing: border-box;
      padding: ${embedded ? "0" : "10px 12px"};
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
      font-size: 14px;
      line-height: 1.45;
      color: ${theme.colors.text};
      word-break: break-word;
    }
    * { box-sizing: border-box; }
    h1, h2, h3, h4 { margin: 0 0 8px; color: ${theme.colors.text}; line-height: 1.25; }
    h1 { font-size: 18px; } h2 { font-size: 16px; } h3 { font-size: 14px; } h4 { font-size: 13px; }
    p { margin: 0 0 8px; }
    ul, ol { margin: 0 0 8px; padding-left: 18px; }
    li { margin: 2px 0; }
    a { color: ${theme.colors.accent}; }
    table { border-collapse: collapse; width: 100%; font-size: 13px; }
    th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid ${theme.colors.borderSoft}; vertical-align: top; }
    th { color: ${theme.colors.textSecondary}; font-weight: 600; }
    code, pre { font-family: ui-monospace, Menlo, monospace; }
    code { background: ${theme.colors.surface}; padding: 1px 4px; border-radius: 4px; font-size: 12px; }
    pre { background: ${theme.colors.surface}; padding: 10px; border-radius: 8px; overflow: auto; margin: 6px 0; }
    svg { max-width: 100%; height: auto; }
    img { max-width: 100%; height: auto; border-radius: 8px; }
    .card, .box { border-radius: 10px; }
  `;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1"/><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; script-src 'unsafe-inline';"/><style>${baseCss}</style></head><body>${sanitized}</body></html>`;
}

function parseHtmlInput(input: unknown): { html: string; height?: number } | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.html !== "string" || !raw.html.trim()) return null;
  const height = typeof raw.height === "number" && Number.isFinite(raw.height) ? clampHeight(raw.height) : undefined;
  return { html: raw.html, ...(height !== undefined ? { height } : {}) };
}

/** Rich model-authored HTML/SVG rendered inside a locked-down WebView card. */
export const GeneratedHtmlCard = memo(function GeneratedHtmlCard({
  input,
  embedded = false,
}: {
  input: unknown;
  embedded?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const parsed = useMemo(() => parseHtmlInput(input), [input]);
  const [height, setHeight] = useState(() => parsed?.height ?? 180);
  // iOS tears down the WebContent process when the app is backgrounded or the
  // page is under memory pressure. A terminated WKWebView stays blank, so
  // remount it (with a small backoff) when WebKit reports the process gone.
  const [webviewKey, setWebviewKey] = useState(0);
  const restartTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartAttempts = useRef(0);
  const restartWebView = useCallback(() => {
    if (restartTimer.current) return;
    const delay = Math.min(1500, 120 * 2 ** restartAttempts.current);
    restartAttempts.current = Math.min(4, restartAttempts.current + 1);
    restartTimer.current = setTimeout(() => {
      restartTimer.current = null;
      setWebviewKey((key) => key + 1);
    }, delay);
  }, []);
  useEffect(
    () => () => {
      if (restartTimer.current) clearTimeout(restartTimer.current);
    },
    [],
  );
  const document = useMemo(
    () => (parsed ? buildDocument(parsed.html, theme, embedded) : ""),
    [embedded, parsed, theme],
  );
  if (!parsed) return null;
  return (
    <View style={[styles.wrap, embedded && styles.wrapEmbedded]}>
      <View style={[styles.card, { height }]}>
        <WebView
          key={webviewKey}
          source={{ html: document, baseUrl: "about:blank" }}
          originWhitelist={["about:blank"]}
          onShouldStartLoadWithRequest={(request) => request.url === "about:blank"}
          onContentProcessDidTerminate={restartWebView}
          onLoad={() => {
            restartAttempts.current = 0;
          }}
          injectedJavaScript={MEASURE_SCRIPT}
          javaScriptEnabled
          scrollEnabled={false}
          bounces={false}
          showsVerticalScrollIndicator={false}
          opaque={false}
          style={styles.web}
          containerStyle={styles.web}
          onMessage={(event) => {
            try {
              const payload = JSON.parse(event.nativeEvent.data) as { type?: string; height?: number };
              if (payload.type === "clacko-ui-height" && typeof payload.height === "number") {
                setHeight(clampHeight(payload.height));
              }
            } catch {
              // Ignore malformed messages from the card page.
            }
          }}
        />
      </View>
    </View>
  );
});

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  wrap: {
    marginVertical: 5,
    alignSelf: "flex-start",
    width: "100%",
    maxWidth: "94%",
  },
  wrapEmbedded: {
    marginVertical: 0,
    maxWidth: "100%",
  },
  card: {
    width: "100%",
    borderRadius: THEME.radii.xl,
    backgroundColor: theme.colors.background,
    overflow: "hidden",
  },
  web: {
    flex: 1,
    backgroundColor: "transparent",
  },
});
