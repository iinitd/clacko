import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useContentStore } from "../../content/content-store";
import { useConnectionStore } from "../../stores/connection-store";
import { useEditorStore } from "../../stores/editor-store";
import { useFilesStore } from "../../stores/files-store";
import { bytesToBase64 } from "../../editor/resolve-doc-images";
import { DocumentToc } from "../../editor/DocumentToc";
import { shareFileWithToast } from "../../editor/share-file";
import { IMAGE_EXTS } from "../../editor/image-formats";
import { THEME } from "../../styles/theme";
import { useI18n } from "../../i18n";
import { registerPlugin } from "../registry";
import type { PreviewPlugin } from "../types";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../../styles/use-appearance";

function extname(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : "";
}

interface LoadedImage {
  uri: string;
  // Pixel size read from the header; null when the format has none we parse.
  width: number | null;
  height: number | null;
}

// The last few images, keyed by path and byte size. Switching between two
// screenshots is common while reading; re-encoding a multi-megabyte picture on
// every tap is what made this feel slow.
const imageCache = new Map<string, LoadedImage>();
const MAX_CACHED = 6;
// A handful of 24 MB pictures would be hundreds of megabytes of base64; keep
// the cache under a budget as well as an entry count.
const MAX_CACHE_CHARS = 24_000_000;

function cacheImage(key: string, entry: LoadedImage): void {
  imageCache.set(key, entry);
  let total = 0;
  for (const cached of imageCache.values()) total += cached.uri.length;
  for (const oldest of imageCache.keys()) {
    if (imageCache.size <= 1) break;
    if (imageCache.size <= MAX_CACHED && total <= MAX_CACHE_CHARS) break;
    total -= imageCache.get(oldest)!.uri.length;
    imageCache.delete(oldest);
  }
}

/**
 * Read an image's pixel size without decoding the whole file. The viewer needs
 * the ratio up front so the picture is not laid out at an arbitrary height
 * before it decodes.
 */
function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      const marker = bytes[offset + 1]!;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
      if (length < 2) break;
      // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        const width = (bytes[offset + 7]! << 8) | bytes[offset + 8]!;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += 2 + length;
    }
  }
  return null;
}

function ImageRenderer() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const path = useContentStore((state) => state.active.path);
  const cwd = useFilesStore((state) => state.cwd);
  const documentTitle = useEditorStore((state) => state.documentTitle);
  const { width: screenWidth } = useWindowDimensions();
  const [image, setImage] = useState<LoadedImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Ratio measured on the fly for formats whose header we don't parse.
  const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
  const [tocOpen, setTocOpen] = useState(false);

  useEffect(() => {
    setMeasured(null);
    if (!path || !cwd) return;
    let cancelled = false;
    setError(null);
    setImage(null);

    void (async () => {
      const client = useConnectionStore.getState().client;
      if (!client) throw new Error("Not connected to backend");
      const file = await client.readFile(cwd, path);
      if (cancelled) return;
      const key = `${cwd}::${path}::${file.size}`;
      const hit = imageCache.get(key);
      if (hit) {
        setImage(hit);
        return;
      }
      const base64 = await bytesToBase64(file.bytes);
      if (cancelled) return;
      const mime = file.mime || "image/png";
      const uri = base64.startsWith("data:") ? base64 : `data:${mime};base64,${base64}`;
      const size = imageSize(file.bytes);
      const entry: LoadedImage = { uri, width: size?.width ?? null, height: size?.height ?? null };
      cacheImage(key, entry);
      setImage(entry);
    })().catch((failure: unknown) => {
      if (cancelled) return;
      setError(failure instanceof Error ? failure.message : t("image.couldNotOpen"));
    });

    return () => {
      cancelled = true;
    };
  }, [cwd, path, t]);

  const dimensions = image?.width && image?.height
    ? { width: image.width, height: image.height }
    : measured;
  const imageWidth = Math.max(1, Math.round(screenWidth));
  const imageHeight = dimensions
    ? Math.max(1, Math.round((imageWidth * dimensions.height) / dimensions.width))
    : Math.round(imageWidth * 0.75);

  return (
    <View style={styles.container}>
      {documentTitle ? (
        <DocumentToc
          title={documentTitle}
          headings={[]}
          open={tocOpen}
          onToggle={() => setTocOpen((value) => !value)}
          onSelect={() => {}}
          onShare={() => shareFileWithToast(cwd, path ?? "")}
        />
      ) : null}

      {error ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          maximumZoomScale={4}
          minimumZoomScale={1}
          bouncesZoom
          centerContent
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          onScroll={(event) =>
            useEditorStore.getState().reportDocumentScroll(event.nativeEvent.contentOffset.y)
          }
          scrollEventThrottle={80}
        >
          {image ? (
            <Image
              source={{ uri: image.uri }}
              style={{ width: imageWidth, height: imageHeight }}
              resizeMode="contain"
              onLoad={(event) => {
                if (dimensions) return;
                const source = event.nativeEvent.source;
                if (source?.width && source?.height) {
                  setMeasured({ width: source.width, height: source.height });
                }
              }}
              onError={() => setError(t("image.couldNotOpen"))}
              accessibilityLabel={documentTitle ?? undefined}
            />
          ) : (
            <View style={[styles.center, { width: imageWidth, height: imageHeight }]}>
              <ActivityIndicator />
            </View>
          )}
        </ScrollView>
      )}
    </View>
  );
}

export const imagePlugin: PreviewPlugin = {
  kind: "preview",
  id: "image",
  title: "Image",
  scope: "file",
  capabilities: { editable: false },

  match: (file) => (IMAGE_EXTS.has(extname(file.path)) ? 150 : false),

  open: async (context, target) => {
    const targetPath = typeof target.path === "string" ? target.path : null;
    if (!context.cwd || !targetPath) return false;
    return context.openDocument(targetPath);
  },

  Renderer: ImageRenderer,
};

registerPlugin(imagePlugin);

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: { flex: 1, backgroundColor: "transparent" },
  scroll: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  errorText: {
    fontSize: 14,
    color: theme.colors.textMuted,
    textAlign: "center",
  },
});
