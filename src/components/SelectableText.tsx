import { useState } from "react";
import {
  StyleSheet,
  Text,
  TextInput,
  type StyleProp,
  type TextStyle,
} from "react-native";

/**
 * Read-only text the user can select normally.
 *
 * `<Text selectable>` on iOS only offers a whole-block Copy: no highlight, no
 * drag handles, no range selection (react-native#13938, open since 2017 and
 * still unfixed). A non-editable multiline TextInput is a real native text
 * view, so selection, handles and the edit menu behave the way they do
 * everywhere else on the platform.
 *
 * The text view still needs an explicit height. Its own `contentSize` follows
 * the frame the text is laid out in, so when the text or the frame changes
 * before the view settles it can report more height than the text needs;
 * applying that value keeps the extra space below the last line. A hidden copy
 * of the same text at the same width is laid out on its own and reports the
 * wrapped height of the text itself (the composer measures its field the same
 * way).
 */
export function SelectableText({
  text,
  style,
  onSelectionChange,
}: {
  text: string;
  style?: StyleProp<TextStyle>;
  /** Reported on every selection change, like a TextInput's own event. */
  onSelectionChange?: (range: { start: number; end: number }) => void;
}) {
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  // The padding belongs to the text view, not to the line layout: measure the
  // text at the width inside the padding and add the vertical padding back.
  const flat = StyleSheet.flatten<TextStyle>([INPUT_STYLE, style]) ?? {};
  const paddingLeft = edge(flat.paddingLeft, flat.paddingHorizontal, flat.padding);
  const paddingRight = edge(flat.paddingRight, flat.paddingHorizontal, flat.padding);
  const paddingTop = edge(flat.paddingTop, flat.paddingVertical, flat.padding);
  const paddingBottom = edge(flat.paddingBottom, flat.paddingVertical, flat.padding);
  const textWidth = Math.max(1, width - paddingLeft - paddingRight);
  return (
    <>
      <TextInput
        editable={false}
        multiline
        scrollEnabled={false}
        value={text}
        onLayout={(event) => {
          // Round down: a text frame measured wider than the input could wrap
          // a line later and leave the last line clipped.
          const next = Math.floor(event.nativeEvent.layout.width);
          if (next > 0 && next !== width) setWidth(next);
        }}
        onSelectionChange={(event) => {
          onSelectionChange?.(event.nativeEvent.selection);
        }}
        // The measured height makes the text view lay out like a plain block
        // of text inside the surrounding modal.
        style={[INPUT_STYLE, style, height > 0 ? { height } : null]}
      />
      {width > 0 ? (
        <Text
          pointerEvents="none"
          accessible={false}
          aria-hidden
          style={[style, MEASURE_STYLE, { width: textWidth }]}
          onLayout={(event) => {
            const next =
              Math.ceil(event.nativeEvent.layout.height) + paddingTop + paddingBottom;
            if (next !== height) setHeight(next);
          }}
        >
          {text}
        </Text>
      ) : null}
    </>
  );
}

function edge(specific: unknown, shorthand: unknown, all: unknown): number {
  const value = specific ?? shorthand ?? all;
  return typeof value === "number" ? value : 0;
}

const INPUT_STYLE = {
  padding: 0,
  margin: 0,
  backgroundColor: "transparent",
  textAlignVertical: "top",
} as const;

// Out of the flow and invisible: the font and wrapping come from the caller's
// style, but margins and padding must not shift the measured line box.
const MEASURE_STYLE: TextStyle = {
  position: "absolute",
  left: 0,
  top: 0,
  opacity: 0,
  padding: 0,
  paddingLeft: 0,
  paddingRight: 0,
  paddingTop: 0,
  paddingBottom: 0,
  margin: 0,
  marginLeft: 0,
  marginRight: 0,
  marginTop: 0,
  marginBottom: 0,
  borderWidth: 0,
  backgroundColor: "transparent",
};
