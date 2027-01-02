const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const projectRoot = __dirname;
const config = getDefaultConfig(projectRoot);

// The EPUB reader ships epub.js as an asset and inlines it into the WebView
// document, so reading works offline.
config.resolver.assetExts.push("epubjs");
// pdf.js and its worker ship as assets so PDFs render inside a WebView.
config.resolver.assetExts.push("pdfjs");
// @plantuml/core and Viz.js ship as assets; Hermes has no WebAssembly, so the
// hidden WebView host loads them from disk and renders PlantUML there.
config.resolver.assetExts.push("plantuml");

// The iOS dev client asks for JS bundles with `Accept: multipart/mixed`.
// Metro answers that with an uncompressed multipart body (~24MB) that also
// carries the download progress chunks; over a remote Tailscale link that
// takes ~20s per reload. Expo's compression middleware skips multipart
// responses, so gzip the multipart stream here instead (~4MB) while keeping
// the format the client needs to show progress.
const zlib = require("zlib");
const originalEnhanceMiddleware = config.server.enhanceMiddleware;
config.server.enhanceMiddleware = (middleware, server) => {
  const next = originalEnhanceMiddleware ? originalEnhanceMiddleware(middleware, server) : middleware;
  return (req, res, nextHandler) => {
    const pathname = (req.url || "").split("?")[0];
    const accept = typeof req.headers.accept === "string" ? req.headers.accept : "";
    const acceptEncoding = typeof req.headers["accept-encoding"] === "string" ? req.headers["accept-encoding"] : "";
    if (
      !pathname.endsWith(".bundle") ||
      !accept.includes("multipart/mixed") ||
      !acceptEncoding.toLowerCase().includes("gzip")
    ) {
      return next(req, res, nextHandler);
    }

    const rawWrite = res.write.bind(res);
    const rawEnd = res.end.bind(res);
    const rawWriteHead = res.writeHead.bind(res);
    const gzip = zlib.createGzip();

    gzip.on("data", (chunk) => {
      if (!rawWrite(chunk)) {
        gzip.pause();
      }
    });
    res.on("drain", () => gzip.resume());
    gzip.on("end", () => rawEnd());

    res.write = (chunk, encoding, callback) => gzip.write(chunk, encoding, callback);
    res.end = (chunk, encoding, callback) => {
      if (typeof chunk === "function") {
        callback = chunk;
        chunk = undefined;
        encoding = undefined;
      } else if (typeof encoding === "function") {
        callback = encoding;
        encoding = undefined;
      }
      gzip.end(chunk, encoding, callback);
      return res;
    };
    res.writeHead = (statusCode, statusMessage, headers) => {
      let responseHeaders = headers;
      let message = statusMessage;
      if (typeof statusMessage !== "string") {
        responseHeaders = statusMessage;
        message = undefined;
      }
      if (Array.isArray(responseHeaders)) {
        const flat = {};
        for (let i = 0; i < responseHeaders.length; i += 2) {
          flat[responseHeaders[i]] = responseHeaders[i + 1];
        }
        responseHeaders = flat;
      }
      responseHeaders = {
        ...(responseHeaders || {}),
        "Content-Encoding": "gzip",
        Vary: "Accept-Encoding",
      };
      return message === undefined
        ? rawWriteHead(statusCode, responseHeaders)
        : rawWriteHead(statusCode, message, responseHeaders);
    };

    return next(req, res, nextHandler);
  };
};

// Custom resolver to handle @getpaseo/* subpath exports that Metro can't resolve.
// The published packages use "exports" maps with subpath patterns like
// "@getpaseo/relay/e2ee" that Metro's default resolver doesn't support.
const originalResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // On web there is no expo-file-system; the desktop shell (Electron) publishes
  // a Node-backed bridge, so the browser build gets a module that uses it and
  // throws when it is absent. Keeps one code path for both targets.
  if (platform === "web" && (moduleName === "expo-file-system" || moduleName === "expo-file-system/legacy")) {
    return { type: "sourceFile", filePath: path.join(projectRoot, "src/platform/desktop-file-system.ts") };
  }

  // Map subpath imports to their dist/ files
  const subpathMappings = {
    "@getpaseo/relay/e2ee": "@getpaseo/relay/dist/e2ee.js",
    "@getpaseo/relay/cloudflare": "@getpaseo/relay/dist/cloudflare-adapter.js",
    "@getpaseo/client/internal/daemon-client": "@getpaseo/client/dist/daemon-client.js",
    "@getpaseo/client/internal/daemon-client-transport-types":
      "@getpaseo/client/dist/daemon-client-transport-types.js",
  };

  const mapped = subpathMappings[moduleName];
  if (mapped) {
    return context.resolveRequest(context, mapped, platform);
  }

  // Fall back to the default resolver
  if (originalResolveRequest) {
    return originalResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
