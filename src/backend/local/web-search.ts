// Keyless web search for the local agent. Bing's RSS endpoint and
// DuckDuckGo's HTML endpoint both return plain HTML/XML we can parse without
// an API key.

const SEARCH_TIMEOUT_MS = 15_000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

function decodeEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchText(url: string, accept: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { Accept: accept, "User-Agent": USER_AGENT },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`search HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

export function parseBingRss(xml: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml)) !== null && results.length < 8) {
    const item = match[1] ?? "";
    const pick = (tag: string) => {
      const found = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(item);
      return found?.[1] ? decodeEntities(found[1]).trim() : "";
    };
    const url = pick("link");
    if (!url) continue;
    results.push({
      title: stripTags(pick("title")) || url,
      url,
      snippet: stripTags(pick("description")),
    });
  }
  return results;
}

export function parseDuckDuckGoHtml(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const linkRe =
    /<a\b[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe =
    /<a\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippets: string[] = [];
  let snippetMatch: RegExpExecArray | null;
  while ((snippetMatch = snippetRe.exec(html)) !== null) {
    snippets.push(stripTags(snippetMatch[1] ?? ""));
  }
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html)) !== null && results.length < 8) {
    let url = decodeEntities(match[1] ?? "");
    // DuckDuckGo wraps links as /l/?uddg=<encoded target>.
    const wrapped = /[?&]uddg=([^&]+)/.exec(url);
    if (wrapped?.[1]) {
      try {
        url = decodeURIComponent(wrapped[1]);
      } catch {
        // Keep the original link when the redirect target is malformed.
      }
    }
    if (!/^https?:\/\//i.test(url)) continue;
    results.push({
      title: stripTags(match[2] ?? "") || url,
      url,
      snippet: snippets[results.length] ?? "",
    });
  }
  return results;
}

export function formatWebSearchResults(results: WebSearchResult[]): string {
  if (results.length === 0) return "No search results.";
  return results
    .map(
      (result, index) =>
        `[${index + 1}] ${result.title}\n${result.url}${
          result.snippet ? `\n${result.snippet.slice(0, 1_200)}` : ""
        }`,
    )
    .join("\n\n");
}

async function searchBing(query: string): Promise<WebSearchResult[]> {
  const xml = await fetchText(
    `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`,
    "application/rss+xml, application/xml, text/xml",
  );
  return parseBingRss(xml);
}

async function searchDuckDuckGo(query: string): Promise<WebSearchResult[]> {
  const html = await fetchText(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    "text/html",
  );
  return parseDuckDuckGoHtml(html);
}

/**
 * Try each keyless source in turn. Bing RSS is first because it answers from
 * mainland networks where DuckDuckGo is blocked; DuckDuckGo is the fallback
 * when Bing is unreachable.
 */
export async function searchWebKeyless(query: string): Promise<string> {
  const errors: string[] = [];
  for (const search of [searchBing, searchDuckDuckGo]) {
    try {
      const results = await search(query);
      if (results.length > 0) return formatWebSearchResults(results);
      errors.push("no results");
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(`Search unavailable (${errors.join("; ")}).`);
}
