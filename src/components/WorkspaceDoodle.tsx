import Svg, { Circle, Ellipse, G, Line, Path, Rect } from "react-native-svg";
import { useTheme } from "../styles/use-appearance";

/** Built-in hand-drawn workspace icon choices. */
export const WORKSPACE_DOODLE_IDS = [
  "leaf",
  "sakura",
  "apple",
  "ghost",
  "robot",
  "rocket",
  "planet",
] as const;

export type WorkspaceDoodleId = (typeof WORKSPACE_DOODLE_IDS)[number];

const WORKSPACE_DOODLE_PREFIX = "doodle:";
const WORKSPACE_DOODLE_SET = new Set<string>(WORKSPACE_DOODLE_IDS);

export function encodeWorkspaceDoodle(id: WorkspaceDoodleId): string {
  return `${WORKSPACE_DOODLE_PREFIX}${id}`;
}

export function parseWorkspaceDoodle(value?: string | null): WorkspaceDoodleId | null {
  if (!value || !value.startsWith(WORKSPACE_DOODLE_PREFIX)) return null;
  const id = value.slice(WORKSPACE_DOODLE_PREFIX.length);
  return WORKSPACE_DOODLE_SET.has(id) ? (id as WorkspaceDoodleId) : null;
}

/** Accept one emoji grapheme; trimming keeps a pasted multi-codepoint emoji intact. */
export function normalizeWorkspaceEmoji(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const SegmenterCtor = (Intl as unknown as {
    Segmenter?: new (locales?: string | string[], options?: { granularity: "grapheme" }) => {
      segment(input: string): Iterable<{ segment: string }>;
    };
  }).Segmenter;
  if (SegmenterCtor) {
    const first = new SegmenterCtor(undefined, { granularity: "grapheme" })
      .segment(trimmed)[Symbol.iterator]().next().value;
    if (first?.segment) return first.segment;
  }
  return Array.from(trimmed)[0] ?? trimmed;
}

export function WorkspaceDoodle({
  name,
  size = 18,
  color,
}: {
  name: WorkspaceDoodleId;
  size?: number;
  color?: import("react-native").ColorValue;
}) {
  const theme = useTheme();
  const tint = color ?? theme.colors.textSecondary;
  const stroke = {
    stroke: tint,
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none",
  };
  const dot = { fill: tint };

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === "leaf" ? (
        <>
          <Ellipse cx="12.5" cy="12" rx="8.5" ry="5.2" transform="rotate(-38 12.5 12)" {...stroke} />
          <Path d="M5.8 17.2L3.8 20M7.2 16L17.8 7.4" {...stroke} />
          <Path d="M10.4 13.3l3.4.1M12.8 11.2l.1-3.3" {...stroke} />
        </>
      ) : null}
      {name === "sakura" ? (
        <>
          {[0, 72, 144, 216, 288].map((degrees) => (
            <G key={degrees} transform={`rotate(${degrees} 12 12)`}>
              <Path
                d="M12 11.5C10.4 9.2 10.2 6.4 12 4.6c1.8 1.8 1.6 4.6 0 6.9z"
                {...stroke}
              />
            </G>
          ))}
          <Circle cx="12" cy="12" r="1.3" {...dot} />
        </>
      ) : null}
      {name === "apple" ? (
        <>
          <Path
            d="M12 7.5c-1.8-1.2-4.8-.8-6 1.3-1.5 2.6-.7 6.7 1.2 9.1 1 1.2 2.3 1.7 3.5 1.2.9-.4 1.7-.4 2.6 0 1.2.5 2.5 0 3.5-1.2 1.9-2.4 2.7-6.5 1.2-9.1-1.2-2.1-4.2-2.5-6-1.3z"
            {...stroke}
          />
          <Path d="M12 7.5c0-1.8.8-3.2 2.2-4" {...stroke} />
          <Path d="M13.4 5.4c1.8-.7 3.2-.1 3.8 1.1-1.4.6-2.9.4-3.9-.4" {...stroke} />
          <Path d="M8.5 10.2c-.5 1-.6 2.2-.3 3.4" {...stroke} />
        </>
      ) : null}
      {name === "ghost" ? (
        <>
          <Path
            d="M5.5 20v-8.5a6.5 6.5 0 0 1 13 0V20l-2.2-1.8-2.2 1.8-2.2-1.8-2.2 1.8-2.2-1.8z"
            {...stroke}
          />
          <Circle cx="9.5" cy="11.8" r="0.9" {...dot} />
          <Circle cx="14.5" cy="11.8" r="0.9" {...dot} />
          <Circle cx="12" cy="14.6" r="1.2" {...stroke} />
        </>
      ) : null}
      {name === "robot" ? (
        <>
          <Line x1="12" y1="2.8" x2="12" y2="5.3" {...stroke} />
          <Circle cx="12" cy="2.4" r="0.9" {...dot} />
          <Rect x="5" y="6.5" width="14" height="11" rx="3.5" {...stroke} />
          <Line x1="3.8" y1="11.5" x2="5" y2="11.5" {...stroke} />
          <Line x1="19" y1="11.5" x2="20.2" y2="11.5" {...stroke} />
          <Circle cx="9.5" cy="11.2" r="1" {...dot} />
          <Circle cx="14.5" cy="11.2" r="1" {...dot} />
          <Path d="M9.5 14.8h5" {...stroke} />
        </>
      ) : null}
      {name === "rocket" ? (
        <>
          <Path
            d="M12 3c2.8 2 4.2 5 4.2 8.5l2.3 2.4h-3.1V17H8.6v-3.1H5.5l2.3-2.4C7.8 8 9.2 5 12 3z"
            {...stroke}
          />
          <Circle cx="12" cy="10" r="1.7" {...stroke} />
          <Path d="M10.2 17.2c0 2 1 3 1.8 3.8.8-.8 1.8-1.8 1.8-3.8" {...stroke} />
        </>
      ) : null}
      {name === "planet" ? (
        <>
          <Circle cx="12" cy="12" r="5.2" {...stroke} />
          <Ellipse cx="12" cy="12" rx="9.5" ry="3" transform="rotate(-25 12 12)" {...stroke} />
          <Circle cx="4.8" cy="5.2" r="0.6" {...dot} />
          <Circle cx="19.4" cy="6.4" r="0.6" {...dot} />
        </>
      ) : null}
    </Svg>
  );
}
