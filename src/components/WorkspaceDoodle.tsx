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

/** Colored pixel-art variants of the same seven icons. */
export const PIXEL_DOODLE_IDS = [
  "pixel-leaf",
  "pixel-sakura",
  "pixel-apple",
  "pixel-ghost",
  "pixel-robot",
  "pixel-rocket",
  "pixel-planet",
  "pixel-star",
  "pixel-tree",
  "pixel-river",
  "pixel-money",
  "pixel-notebook",
  "pixel-city",
  "pixel-house",
] as const;

export type PixelDoodleId = (typeof PIXEL_DOODLE_IDS)[number];

export type AvatarDoodleId = WorkspaceDoodleId | PixelDoodleId;

export function isPixelDoodle(name: AvatarDoodleId): name is PixelDoodleId {
  return name.startsWith("pixel-");
}

export const PIXEL_DOODLE_SIZE = 16;

/**
 * 16x16 colored pixel sprites, drawn on the same 24x24 viewBox (1.5 units per
 * cell). Each letter is a palette entry; "." stays transparent.
 */
export const PIXEL_DOODLE_ROWS: Record<PixelDoodleId, readonly string[]> = {
  "pixel-leaf": [
    "................",
    "................",
    "..........OO....",
    "........OOHWO...",
    ".......OHHWVVO..",
    "......OHHWVVSO..",
    ".....OHHWVVSSO..",
    "....OHHWVVSSO...",
    "....OHWVVSSSO...",
    "....OWVVSSSO....",
    "....OVVSSSO.....",
    "....OWSSOO......",
    ".....OOO........",
    "....OO..........",
    "..OOO...........",
    "..O.............",
  ],
  "pixel-sakura": [
    "................",
    "................",
    "......O..O......",
    ".....OHOOHO.....",
    "...OOOHHHHOOO...",
    "...OHHOHHOWWO...",
    "...OHHOWWOWWO...",
    "..OHHWWCCWWWSO..",
    "..OWWOOCCOOSSO..",
    "...OOWWWSSSOO...",
    "...OWWSSSSSSO...",
    "...OOSSSSSSOO...",
    ".....OSOOSO.....",
    ".....OO..OO.....",
    "................",
    "................",
  ],
  "pixel-apple": [
    "................",
    "................",
    "................",
    "........TTL.....",
    "........TTGL....",
    ".....OOTTTGL....",
    "...OOHWTTTSGO...",
    "..OHHHWWWWSSSO..",
    "..OHHHWWWWSSSO..",
    "..OWWWWWWWSSSO..",
    "..OSSSSSSSSSSO..",
    "..OSSSSSSSSSSO..",
    "...OSSSSSSSSO...",
    "....OOOOOOOO....",
    "................",
    "................",
  ],
  "pixel-ghost": [
    "................",
    ".....OOOOOO.....",
    "...OOWWWWWWOO...",
    "..OWWWWWWWWWWO..",
    ".OWWWWWWWWWWWWO.",
    ".OWWWWWWWWWWWWO.",
    "OWWWWWWWWWWWWWWO",
    "OWWWWWWWWWWWWWWO",
    "OWWWEEWWWWEEWWWO",
    "OWWWEEWWWWEEWWWO",
    "OWBBWWWWWWWWBBWO",
    "OWWWWWWEEWWWWSSO",
    "OWWWWWWEEWWWWSSO",
    "OSSSSSSSSSSSSSSO",
    "OSOOSSSOOSSSOOSO",
    "OO..OOO..OOO..OO",
  ],
  "pixel-robot": [
    "................",
    ".......OO.......",
    "......OYYO......",
    ".......OO.......",
    ".......OO.......",
    "...OOOOOOOOOO...",
    "..OWWWWWWWWWWO..",
    ".OWWHHWWWWWWWWO.",
    ".OWWWWWWWWWWWWO.",
    ".OWEEWWWWWWEEWO.",
    ".OWEEWWWWWWEEWO.",
    ".OWWWWWWWWWWWWO.",
    ".OWWWWWWWWWSSWO.",
    "..OWWWWWWWWSSO..",
    "...OOOOOOOOOO...",
    "................",
  ],
  "pixel-rocket": [
    "................",
    ".......OO.......",
    "......ORRO......",
    ".....ORRRRO.....",
    ".....OWWWWO.....",
    "....OOWBBWOO....",
    "....OWBHBBWO....",
    "....OWBBBBWO....",
    "....OOWBBWOO....",
    "....OOWWWWOO....",
    "...OOWWWWWWOO...",
    "..ORROWSSWORRO..",
    "...OOWWWWWWOO...",
    "....OOFYYFOO....",
    ".....OFYYFO.....",
    "......OYYO......",
  ],
  "pixel-planet": [
    "................",
    "..............R.",
    ".............RYR",
    "..............R.",
    "......OOOO......",
    ".....OHHHHO.....",
    "....OHHHHHGO....",
    "...OHHHHWWGGO...",
    "...OHHWWWWWSO...",
    "...OWWWGGSSSO...",
    "....OGGSSSSO....",
    "....OSSSSSSO....",
    "..Y..OOSSOO.....",
    ".YYY...OO.......",
    "..Y.............",
    "................",
  ],
  "pixel-star": [
    "................",
    "................",
    ".......OO.......",
    "......OHO.......",
    "......OHHO......",
    "...OOOHHHWOOO...",
    "..OHHHHWWWWWWO..",
    "...OHWWWWWWWO...",
    "...OWWWWWWSO....",
    "....OWWWSSSO....",
    "....OWSSSSSO....",
    "....OSSOOSSO....",
    "....OOO..OOO....",
    "................",
    "................",
    "................",
  ],
  "pixel-tree": [
    "................",
    ".......OO.......",
    "......OHHO......",
    ".....OHWWSO.....",
    "....OHWWWWSO....",
    "...OHHWWWWSSO...",
    "..OHHWWWWWSSSO..",
    ".OOHHWWWWWWSSSO.",
    "....OOHWWWSO....",
    "...OHHWWWWSSO...",
    "..OHHWWWWWSSSO..",
    ".OOHHWWWWWWSSSO.",
    ".OOOOTTTTTTOOOO.",
    ".....OTTTTO.....",
    "......OOOO......",
    "................",
  ],
  "pixel-river": [
    "................",
    "................",
    "......OOOO......",
    "....OOWWWWO.....",
    "...OWWWSOOOO....",
    "..OWWWSO...O....",
    "..OWWSO.........",
    ".OWWWSO.........",
    ".OWWWSO.........",
    ".OWWWSSO........",
    ".OWWWWSSO....OO.",
    ".OWWWWWWSOOOOWO.",
    ".OWWWWWWWWWWWWO.",
    ".OWWWWWWWWWWWWO.",
    ".OOOOOOOOOOOOOO.",
    "................",
  ],
  "pixel-money": [
    "................",
    "................",
    "................",
    "..OOOOOOOOOOOO..",
    ".OHSSSSSSSSSSHO.",
    ".OSWWHMMMHHWWSO.",
    ".OSWWHMHHHHWWSO.",
    ".OSWWHMMMHHWWSO.",
    ".OSWWHHHMHHWWSO.",
    ".OSWWHMMMHHWWSO.",
    ".OSWWHHHHHHWWSO.",
    ".OHSSSSSSSSSSHO.",
    "..OOOOOOOOOOOO..",
    "................",
    "................",
    "................",
  ],
  "pixel-notebook": [
    "................",
    "................",
    "...OOOOOOOOOO...",
    "...ORBBBBBBBO...",
    "...ORBWWWWWBO...",
    "...ORBWHHHWBO...",
    "...ORBWWWWWBO...",
    "...ORBWHHHWBO...",
    "...ORBWWWWWBO...",
    "...ORBWHHHWBO...",
    "...ORBWWWWWBO...",
    "...ORBBBBBBBO...",
    "...ORBBBBBBBO...",
    "...OOOOOOOOOO...",
    "................",
    "................",
  ],
  "pixel-city": [
    ".......R........",
    ".......OO.......",
    ".....OHOOSO.....",
    ".....OWWWSO.....",
    ".....OYWWYOOOOO.",
    ".....OYWWYOORPO.",
    ".OOOOOWWWSOOYYO.",
    ".OGTOOYWWDOODDO.",
    ".OYYOOYWWDOORPO.",
    ".OGTOOWWWSOOYDO.",
    ".OGTOOYWWYOOYDO.",
    ".OYYOOYWWYOORPO.",
    ".OOOOOOOOOOOOOO.",
    "OOOOOOOOOOOOOOOO",
    "................",
    "................",
  ],
  "pixel-house": [
    "................",
    ".......OO.......",
    "......ORRO......",
    ".....OLRRPO.....",
    "....OLLRRPPO....",
    "...OLLLRRPPPO...",
    "..OLLLLRRPPPPO..",
    ".OOOOOOOOOOOOOO.",
    "...OHHHHHHHHO...",
    "...OWHBWWHBWO...",
    "...OWBBDDBBWO...",
    "...OWWWDYWWWO...",
    "...OWWWDDWWWO...",
    "...OOOOOOOOOO...",
    "................",
    "................",
  ],
};

/**
 * Notebook opening frames share the closed book's height (rows 2-13) and grow
 * outward symmetrically: closed 10 wide -> half-open 12 wide -> open 14 wide.
 */
export const NOTEBOOK_PIXEL_MID_ROWS: readonly string[] = [
  "................",
  "................",
  "..OOOOOOOOOOOO..",
  "..OPPPPPPPPPPO..",
  "..OBBBBSSWWWWO..",
  "..OBBBBSSWWWWO..",
  "..OBBBBSSHHHHO..",
  "..OBBBBSSWWWWO..",
  "..OBBBBSSHHHHO..",
  "..OBBBBSSWWWWO..",
  "..OBBBBSSHHHHO..",
  "..OBBBBSSWWWWO..",
  "..OPPPPPPPPPPO..",
  "..OOOOOOOOOOOO..",
  "................",
  "................",
];

/** Cover still shrinking on the left edge, left page partially revealed. */
export const NOTEBOOK_PIXEL_FLIP_ROWS: readonly string[] = [
  "................",
  "................",
  ".OOOOOOOOOOOOOO.",
  ".OPPPPPPPPPPPPO.",
  ".OBBWWWSSWWWWWO.",
  ".OBBWWWSSWWWWWO.",
  ".OBBHHWSSWHHHWO.",
  ".OBBWWWSSWWWWWO.",
  ".OBBHHWSSWHHHWO.",
  ".OBBWWWSSWWWWWO.",
  ".OBBHHWSSWHHHWO.",
  ".OBBWWWSSWWWWWO.",
  ".OPPPPPPPPPPPPO.",
  ".OOOOOOOOOOOOOO.",
  "................",
  "................",
];

export const NOTEBOOK_PIXEL_OPEN_ROWS: readonly string[] = [
  "................",
  "................",
  ".OOOOOOOOOOOOOO.",
  ".OPPPPPPPPPPPPO.",
  ".OWWWWWSSWWWWWO.",
  ".OWWWWWSSWWWWWO.",
  ".OWHHHWSSWHHHWO.",
  ".OWWWWWSSWWWWWO.",
  ".OWHHHWSSWHHHWO.",
  ".OWWWWWSSWWWWWO.",
  ".OWHHHWSSWHHHWO.",
  ".OWWWWWSSWWWWWO.",
  ".OPPPPPPPPPPPPO.",
  ".OOOOOOOOOOOOOO.",
  "................",
  "................",
];

export const PIXEL_DOODLE_PALETTES: Record<PixelDoodleId, Record<string, string>> = {
  // O outline, W base, S shade, V vein, H highlight
  "pixel-leaf": { O: "#1f5a35", W: "#57b85a", S: "#3a8f49", V: "#1f5a35", H: "#8fe07a" },
  // O outline, W base, S shade, H highlight, C center
  "pixel-sakura": { O: "#8a3b5c", W: "#ffb7d5", S: "#f28bb8", H: "#ffe1ef", C: "#ffd75e" },
  // O outline, W base, S shade, H highlight, T stem, G leaf, L leaf outline
  "pixel-apple": {
    O: "#6e1f2e",
    W: "#ec4b4b",
    S: "#b8323f",
    H: "#ff9d9d",
    T: "#7a4b2c",
    G: "#57b85a",
    L: "#1f5a35",
  },
  // O outline, W base, S shade, E eyes/mouth, B blush
  "pixel-ghost": { O: "#3d355f", W: "#f6f3ff", S: "#c9c0ee", E: "#2e2848", B: "#f7a8c4" },
  // O outline, W body, S shade, H highlight, E eyes, Y antenna
  "pixel-robot": {
    O: "#2d3a55",
    W: "#c7d5e8",
    S: "#8aa3c4",
    H: "#eef6ff",
    E: "#2d3a55",
    Y: "#ffd166",
  },
  // O outline, W body, S shade, H highlight, R nose/fins, B window, F flame, Y flame core
  "pixel-rocket": {
    O: "#2f3348",
    W: "#f1f4fb",
    S: "#c5cde3",
    H: "#ffffff",
    R: "#ef5d5d",
    B: "#52c7f2",
    F: "#ff8a3d",
    Y: "#ffd166",
  },
  // O outline, W ocean, S shade, H highlight, G land, R/Y stars
  "pixel-planet": {
    O: "#1e3a5f",
    W: "#4aa8e8",
    S: "#2f7fbf",
    H: "#a8dcff",
    G: "#57b85a",
    R: "#ffd166",
    Y: "#ffe9a8",
  },
  // O outline, W base, S shade, H highlight
  "pixel-star": { O: "#7a4a12", W: "#ffd75e", S: "#f2a93b", H: "#fff2b0" },
  // O outline, W leaf, S shade, H highlight, T trunk, K trunk dark
  "pixel-tree": {
    O: "#1f5a35",
    W: "#57b85a",
    S: "#3a8f49",
    H: "#8fe07a",
    T: "#7a4b2c",
    K: "#5a3520",
  },
  // O wave outline, W outer water, S inner curl
  "pixel-river": {
    O: "#1f4e79",
    W: "#55acee",
    S: "#226699",
    H: "#a8dcff",
    F: "#f2fbff",
  },
  // O outline, W bill light green, S inner green, H pale center, M symbol
  "pixel-money": {
    O: "#1f4a2c",
    W: "#8ce09a",
    S: "#3a8f49",
    H: "#e1fad9",
    M: "#1f4a2c",
  },
  // O outline, B cover, P cover rim, R spine, S page fold, W page, H lines
  "pixel-notebook": {
    O: "#2b2a55",
    B: "#7c6cf0",
    P: "#5a4bc4",
    R: "#ff8a8a",
    S: "#4b3fa8",
    W: "#f3f0ff",
    H: "#b8adff",
  },
  // O outline, W/S/H blue tower, G/T teal tower, R/P coral tower, Y/D windows
  "pixel-city": {
    O: "#2b2a55",
    W: "#8fa8e8",
    S: "#6179c4",
    H: "#cfe0ff",
    G: "#57c7b8",
    T: "#3a9c95",
    R: "#ff8a6a",
    P: "#d96b52",
    Y: "#ffd166",
    D: "#3b4f8f",
  },
  // O outline, R/P/L roof, W/H wall, D door, B windows, Y knob
  "pixel-house": {
    O: "#3a2b45",
    R: "#ff7a6b",
    P: "#c94a5a",
    L: "#ffb199",
    W: "#ffe9b8",
    H: "#fff6dc",
    D: "#8a5a3c",
    B: "#6cc8ff",
    Y: "#ffd166",
  },
};

/** Same ghost with closed eyes for the animated blink. */
export const GHOST_PIXEL_BLINK_ROWS: readonly string[] = [
  "................",
  ".....OOOOOO.....",
  "...OOWWWWWWOO...",
  "..OWWWWWWWWWWO..",
  ".OWWWWWWWWWWWWO.",
  ".OWWWWWWWWWWWWO.",
  "OWWWWWWWWWWWWWWO",
  "OWWWWWWWWWWWWWWO",
  "OWWWWWWWWWWWWWWO",
  "OWWWEEWWWWEEWWWO",
  "OWBBWWWWWWWWBBWO",
  "OWWWWWWEEWWWWSSO",
  "OWWWWWWEEWWWWSSO",
  "OSSSSSSSSSSSSSSO",
  "OSOOSSSOOSSSOOSO",
  "OO..OOO..OOO..OO",
];

/** Same-letter pixel runs are drawn as merged rects to keep SVG node count low. */
function pixelsToRects(rows: readonly string[]) {
  const cell = 24 / PIXEL_DOODLE_SIZE;
  const rects: { x: number; y: number; w: number; h: number; ch: string }[] = [];
  rows.forEach((row, r) => {
    let start = -1;
    for (let c = 0; c <= row.length; c += 1) {
      const ch = row[c];
      const filled = ch !== undefined && ch !== ".";
      if (filled && start < 0) start = c;
      if ((!filled || row[c] !== row[start]) && start >= 0) {
        rects.push({ x: start * cell, y: r * cell, w: (c - start) * cell, h: cell, ch: row[start] });
        start = filled ? c : -1;
      }
    }
  });
  return rects;
}

/** Pixel-art sprite rendered inside the shared 24x24 doodle viewBox. */
export function PixelDoodleLayer({
  rows,
  palette,
  color,
}: {
  rows: readonly string[];
  palette?: Record<string, string>;
  color?: import("react-native").ColorValue;
}) {
  return (
    <>
      {pixelsToRects(rows).map((rect, index) => (
        <Rect
          key={`${rect.x}-${rect.y}-${index}`}
          x={rect.x}
          y={rect.y}
          width={rect.w}
          height={rect.h}
          fill={palette?.[rect.ch] ?? color ?? "#000"}
        />
      ))}
    </>
  );
}

export function WorkspaceDoodle({
  name,
  size = 18,
  color,
}: {
  name: AvatarDoodleId;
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

  if (isPixelDoodle(name)) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <PixelDoodleLayer
          rows={PIXEL_DOODLE_ROWS[name]}
          palette={PIXEL_DOODLE_PALETTES[name]}
          color={tint}
        />
      </Svg>
    );
  }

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
