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
