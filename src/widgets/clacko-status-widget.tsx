import { HStack, Image, Text, VStack } from "@expo/ui/swift-ui";
import {
  containerBackground,
  font,
  foregroundStyle,
  lineLimit,
  padding,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget } from "expo-widgets";

export type ClackoStatusKind = "running" | "waiting" | "idle" | "offline";

export type ClackoStatusWidgetProps = {
  status: ClackoStatusKind;
  title: string;
  detail: string;
  updatedAt: number;
};

function ClackoStatusLayout(
  props: ClackoStatusWidgetProps,
  environment: { colorScheme?: "light" | "dark" },
) {
  "widget";
  const dark = environment.colorScheme === "dark";
  const accent =
    props.status === "running"
      ? "#34C759"
      : props.status === "waiting"
        ? "#FF9F0A"
        : props.status === "offline"
          ? "#8E8E93"
          : "#007AFF";
  const symbol =
    props.status === "running"
      ? "sparkles"
      : props.status === "waiting"
        ? "hand.raised.fill"
        : props.status === "offline"
          ? "wifi.slash"
          : "checkmark.circle.fill";
  const updated = new Date(props.updatedAt);
  const hours = String(updated.getHours()).padStart(2, "0");
  const minutes = String(updated.getMinutes()).padStart(2, "0");

  return (
    <VStack
      alignment="leading"
      spacing={6}
      modifiers={[
        padding({ all: 14 }),
        containerBackground(dark ? "#1C1C1E" : "#FFFFFF", "widget"),
        widgetURL("puff://writer/session"),
      ]}
    >
      <HStack spacing={6}>
        <Image systemName={symbol} size={14} color={accent} />
        <Text modifiers={[font({ size: 12, weight: "semibold" }), foregroundStyle(accent)]}>
          {props.detail}
        </Text>
      </HStack>
      <Text
        modifiers={[
          font({ size: 16, weight: "bold" }),
          foregroundStyle(dark ? "#FFFFFF" : "#111111"),
          lineLimit(1),
        ]}
      >
        {props.title}
      </Text>
      <Text modifiers={[font({ size: 11 }), foregroundStyle("#8E8E93")]}>
        {`Updated ${hours}:${minutes}`}
      </Text>
    </VStack>
  );
}

export const ClackoStatusWidget = createWidget<ClackoStatusWidgetProps>(
  "ClackoStatus",
  ClackoStatusLayout,
);
