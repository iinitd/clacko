import Svg, { Circle, Line, Path, Polyline, Rect } from "react-native-svg";
import { useTheme } from "../styles/use-appearance";

// Minimal stroke (line) icons, Feather-style: a single-colour 24×24 viewBox
// drawn with round caps/joins. We keep just the glyphs the editor top bar
// needs so we don't pull in a whole icon font. `size`/`color` mirror the usual
// icon API; stroke width scales lightly with size to stay crisp.
export type IconName =
  | "folder"
  | "folder-open"
  | "link"
  | "edit"
  | "check"
  | "stop"
  | "refresh"
  | "chat"
  | "chat-bubble"
  | "settings"
  | "chevron-right"
  | "chevron-left"
  | "eye"
  | "dice"
  | "copy"
  | "eye-off"
  | "chevron-down"
  | "chevron-up"
  | "toc"
  | "minimize"
  | "file"
  | "folio"
  | "close"
  | "send"
  | "target"
  | "plus"
  | "pin"
  | "star"
  | "star-filled"
  | "arrow-down"
  | "image"
  | "grid"
  | "list"
  | "sliders"
  | "more"
  | "cpu"
  | "rows"
  | "archive"
  | "user"
  | "robot"
  | "cloud";

interface IconProps {
  name: IconName;
  size?: number;
  color?: import("react-native").ColorValue;
  strokeWidth?: number;
}

export function Icon({
  name,
  size = 20,
  color,
  strokeWidth = 1.75,
}: IconProps) {
  const theme = useTheme();
  const tint = color ?? theme.colors.textSecondary;
  const common = {
    stroke: tint,
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none",
  };

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === "folder-open" ? (
        <Path
          d="M5.3 14.8L6.7 11.8C7.2 10.2 8.6 9.8 11.5 9.8H17.3C20.1 9.8 21.9 11.5 21.4 13.8C21.2 17.6 18.8 20.3 15.2 20.3H8.8C5.4 20.3 1.8 18.4 1.8 14.2V6.8C1.8 4.2 3.8 3 6.8 3H7.2C8.2 3 9.1 3.2 9.7 4.2L10.3 4.9C10.9 5.4 11.6 5.6 12.6 5.6H14.6C17 5.6 18.4 7.4 18.4 9.8"
          {...common}
        />
      ) : null}
      {name === "cloud" ? (
        <Path
          d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"
          {...common}
        />
      ) : null}
      {name === "folder" ? (
        <Path
          d="M3 8a4 4 0 0 1 4-4h4l2 2.5h4a4 4 0 0 1 4 4V16a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8z"
          {...common}
        />
      ) : null}
      {name === "link" ? (
        <>
          <Path d="M9 17H7A5 5 0 0 1 7 7h2" {...common} />
          <Path d="M15 7h2a5 5 0 1 1 0 10h-2" {...common} />
          <Line x1="8" y1="12" x2="16" y2="12" {...common} />
        </>
      ) : null}
      {name === "edit" ? (
        <>
          <Path d="M12 20h9" {...common} />
          <Path
            d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"
            {...common}
          />
        </>
      ) : null}
      {name === "check" ? (
        <Polyline points="20 6 9 17 4 12" {...common} />
      ) : null}
      {name === "stop" ? (
        <Rect x="6" y="6" width="12" height="12" rx="2" {...common} fill={tint} />
      ) : null}
      {name === "refresh" ? (
        <>
          <Path d="M20 6v5h-5" {...common} />
          <Path d="M4 18v-5h5" {...common} />
          <Path d="M18.4 9A7 7 0 0 0 6.2 6.2L4 8" {...common} />
          <Path d="M5.6 15A7 7 0 0 0 17.8 17.8L20 16" {...common} />
        </>
      ) : null}
      {name === "chat" ? (
        <Path
          d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9l-4 3v-3H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"
          {...common}
        />
      ) : null}
      {name === "chat-bubble" ? (
        <Path
          d="M8.5 4h7A5.5 5.5 0 0 1 21 9.5v3a5.5 5.5 0 0 1-5.5 5.5h-3L8.5 22V18a5.5 5.5 0 0 1-5.5-5.5v-3A5.5 5.5 0 0 1 8.5 4z"
          {...common}
        />
      ) : null}
      {name === "settings" ? (
        <>
          <Circle cx="12" cy="12" r="3" {...common} />
          <Path
            d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
            {...common}
          />
        </>
      ) : null}
      {name === "chevron-right" ? (
        <Polyline points="9 6 15 12 9 18" {...common} />
      ) : null}
      {name === "chevron-left" ? (
        <Polyline points="15 6 9 12 15 18" {...common} />
      ) : null}
      {name === "copy" ? (
        <>
          <Rect x="9" y="9" width="11" height="11" rx="2" {...common} />
          <Path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" {...common} />
        </>
      ) : null}
      {name === "dice" ? (
        <>
          <Rect x="3" y="3" width="18" height="18" rx="4" {...common} />
          <Circle cx="8.5" cy="8.5" r="1.1" fill={tint} stroke="none" />
          <Circle cx="15.5" cy="8.5" r="1.1" fill={tint} stroke="none" />
          <Circle cx="12" cy="12" r="1.1" fill={tint} stroke="none" />
          <Circle cx="8.5" cy="15.5" r="1.1" fill={tint} stroke="none" />
          <Circle cx="15.5" cy="15.5" r="1.1" fill={tint} stroke="none" />
        </>
      ) : null}
      {name === "eye" ? (
        <>
          <Path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" {...common} />
          <Circle cx="12" cy="12" r="3" {...common} />
        </>
      ) : null}
      {name === "eye-off" ? (
        <>
          <Path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" {...common} />
          <Circle cx="12" cy="12" r="3" {...common} />
          <Line x1="3" y1="21" x2="21" y2="3" {...common} />
        </>
      ) : null}
      {name === "chevron-down" ? (
        <Polyline points="6 9 12 15 18 9" {...common} />
      ) : null}
      {name === "chevron-up" ? (
        <Polyline points="6 15 12 9 18 15" {...common} />
      ) : null}
      {name === "toc" ? (
        <>
          <Line x1="8.5" y1="6" x2="20" y2="6" {...common} />
          <Line x1="8.5" y1="12" x2="20" y2="12" {...common} />
          <Line x1="8.5" y1="18" x2="20" y2="18" {...common} />
          <Circle cx="4.5" cy="6" r="1.2" fill={tint} stroke="none" />
          <Circle cx="4.5" cy="12" r="1.2" fill={tint} stroke="none" />
          <Circle cx="4.5" cy="18" r="1.2" fill={tint} stroke="none" />
        </>
      ) : null}
      {name === "minimize" ? (
        <>
          <Polyline points="6.5 12.5 12 16.5 17.5 12.5" {...common} />
          <Polyline points="6.5 7.5 12 11.5 17.5 7.5" {...common} />
        </>
      ) : null}
      {name === "arrow-down" ? (
        <>
          <Line x1="12" y1="5" x2="12" y2="19" {...common} />
          <Polyline points="6 13 12 19 18 13" {...common} />
        </>
      ) : null}
      {name === "file" ? (
        <>
          <Path
            d="M14 3H9.5A5.5 5.5 0 0 0 4 8.5v7A5.5 5.5 0 0 0 9.5 21h5A5.5 5.5 0 0 0 20 15.5V11z"
            {...common}
          />
          <Path d="M14 3v5.5a2.5 2.5 0 0 0 2.5 2.5H20" {...common} />
        </>
      ) : null}
      {name === "folio" ? (
        <>
          <Rect x="4" y="4" width="16" height="16" rx="2.5" {...common} />
          <Line x1="9" y1="4" x2="9" y2="20" {...common} />
          <Line x1="12" y1="8.5" x2="16.5" y2="8.5" {...common} />
          <Line x1="12" y1="12" x2="16.5" y2="12" {...common} />
        </>
      ) : null}
      {name === "close" ? (
        <>
          <Line x1="6" y1="6" x2="18" y2="18" {...common} />
          <Line x1="18" y1="6" x2="6" y2="18" {...common} />
        </>
      ) : null}
      {name === "list" ? (
        <>
          <Line x1="8" y1="6" x2="21" y2="6" {...common} />
          <Line x1="8" y1="12" x2="21" y2="12" {...common} />
          <Line x1="8" y1="18" x2="21" y2="18" {...common} />
          <Line x1="3" y1="6" x2="3.01" y2="6" {...common} />
          <Line x1="3" y1="12" x2="3.01" y2="12" {...common} />
          <Line x1="3" y1="18" x2="3.01" y2="18" {...common} />
        </>
      ) : null}
      {name === "archive" ? (
        <>
          <Polyline points="21 8 21 21 3 21 3 8" {...common} />
          <Rect x="1" y="3" width="22" height="5" rx="1" {...common} />
          <Line x1="10" y1="12" x2="14" y2="12" {...common} />
        </>
      ) : null}
      {name === "user" ? (
        <>
          {/* Closed at the shoulders' base: an open arc left the glyph looking
              cut off at the bottom. */}
          <Path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2z" {...common} />
          <Circle cx="12" cy="7" r="4" {...common} />
        </>
      ) : null}
      {name === "robot" ? (
        <>
          <Rect x="4" y="7" width="16" height="13" rx="3.2" {...common} />
          <Line x1="12" y1="7" x2="12" y2="4.4" {...common} />
          <Circle cx="12" cy="3.2" r="1.3" {...common} />
          <Circle cx="9" cy="12.3" r="1.15" fill={tint} stroke="none" />
          <Circle cx="15" cy="12.3" r="1.15" fill={tint} stroke="none" />
          <Line x1="9.2" y1="16.4" x2="14.8" y2="16.4" {...common} />
          <Line x1="2.4" y1="11.5" x2="4" y2="11.5" {...common} />
          <Line x1="2.4" y1="15" x2="4" y2="15" {...common} />
          <Line x1="20" y1="11.5" x2="21.6" y2="11.5" {...common} />
          <Line x1="20" y1="15" x2="21.6" y2="15" {...common} />
        </>
      ) : null}
      {name === "rows" ? (
        <>
          <Rect x="3" y="4.5" width="18" height="3" rx="1.5" {...common} strokeWidth={1.3} />
          <Rect x="3" y="10.5" width="18" height="3" rx="1.5" {...common} strokeWidth={1.3} />
          <Rect x="3" y="16.5" width="18" height="3" rx="1.5" {...common} strokeWidth={1.3} />
        </>
      ) : null}
      {name === "cpu" ? (
        <>
          <Rect x="4" y="4" width="16" height="16" rx="2" {...common} />
          <Rect x="9" y="9" width="6" height="6" rx="1" {...common} />
          <Line x1="9" y1="1.5" x2="9" y2="4" {...common} />
          <Line x1="15" y1="1.5" x2="15" y2="4" {...common} />
          <Line x1="9" y1="20" x2="9" y2="22.5" {...common} />
          <Line x1="15" y1="20" x2="15" y2="22.5" {...common} />
          <Line x1="1.5" y1="9" x2="4" y2="9" {...common} />
          <Line x1="1.5" y1="15" x2="4" y2="15" {...common} />
          <Line x1="20" y1="9" x2="22.5" y2="9" {...common} />
          <Line x1="20" y1="15" x2="22.5" y2="15" {...common} />
        </>
      ) : null}
      {name === "more" ? (
        <>
          <Circle cx="5" cy="12" r="1.4" fill={tint} stroke="none" />
          <Circle cx="12" cy="12" r="1.4" fill={tint} stroke="none" />
          <Circle cx="19" cy="12" r="1.4" fill={tint} stroke="none" />
        </>
      ) : null}
      {name === "sliders" ? (
        <>
          <Line x1="4" y1="7" x2="20" y2="7" {...common} />
          <Circle cx="9" cy="7" r="2" {...common} />
          <Line x1="4" y1="12" x2="20" y2="12" {...common} />
          <Circle cx="15" cy="12" r="2" {...common} />
          <Line x1="4" y1="17" x2="20" y2="17" {...common} />
          <Circle cx="11" cy="17" r="2" {...common} />
        </>
      ) : null}
      {name === "grid" ? (
        <>
          <Path
            d="M6.4 3h.7a3.4 3.4 0 0 1 3.4 3.4V8.5a2 2 0 0 1-2 2H6.4A3.4 3.4 0 0 1 3 7.1V6.4A3.4 3.4 0 0 1 6.4 3z"
            {...common}
          />
          <Path
            d="M16.9 3h.7A3.4 3.4 0 0 1 21 6.4v.7a3.4 3.4 0 0 1-3.4 3.4h-2.1a2 2 0 0 1-2-2V6.4A3.4 3.4 0 0 1 16.9 3z"
            {...common}
          />
          <Path
            d="M6.4 13.5h2.1a2 2 0 0 1 2 2v2.1a3.4 3.4 0 0 1-3.4 3.4h-.7A3.4 3.4 0 0 1 3 17.6v-.7a3.4 3.4 0 0 1 3.4-3.4z"
            {...common}
          />
          <Path
            d="M15.5 13.5h2.1a3.4 3.4 0 0 1 3.4 3.4v.7a3.4 3.4 0 0 1-3.4 3.4h-.7a3.4 3.4 0 0 1-3.4-3.4v-2.1a2 2 0 0 1 2-2z"
            {...common}
          />
        </>
      ) : null}
      {name === "image" ? (
        <>
          <Rect x="3" y="3" width="18" height="18" rx="5.5" ry="5.5" {...common} />
          <Circle cx="8.5" cy="8.5" r="1.5" {...common} />
          <Path
            d="M5 17l4.2-4.2a1.2 1.2 0 0 1 1.7 0l2.5 2.5 2.4-2.4a1.2 1.2 0 0 1 1.7 0L19 15.5"
            {...common}
          />
        </>
      ) : null}
      {name === "send" ? (
        <Path d="M8 15l4-6 4 6" {...common} />
      ) : null}
      {name === "target" ? (
        <>
          <Circle cx="12" cy="12" r="9" {...common} />
          <Circle cx="12" cy="12" r="4" {...common} />
          <Circle cx="12" cy="12" r="1" {...common} fill={tint} />
        </>
      ) : null}
      {name === "plus" ? (
        <>
          <Line x1="12" y1="5" x2="12" y2="19" {...common} />
          <Line x1="5" y1="12" x2="19" y2="12" {...common} />
        </>
      ) : null}
      {name === "pin" ? (
        <>
          <Line x1="12" y1="17" x2="12" y2="22" {...common} />
          <Path
            d="M9 3h6v2l-1 2v4l3 3H7l3-3V7L9 5V3z"
            {...common}
          />
        </>
      ) : null}
      {name === "star" || name === "star-filled" ? (
        <Path
          d="m12 3 2.75 5.57 6.15.9-4.45 4.34 1.05 6.13L12 18.05 6.5 20.94l1.05-6.13L3.1 9.47l6.15-.9L12 3z"
          {...common}
          fill={name === "star-filled" ? color : "none"}
        />
      ) : null}
    </Svg>
  );
}
