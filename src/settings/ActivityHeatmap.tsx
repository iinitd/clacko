import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { THEME } from "../styles/theme";
import { useI18n, type Language } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";
import { sumTokenCounts, type TokenCounts } from "../stores/token-ledger-store";

// A phone gets a readable half year; a wide window can afford the full GitHub
// year without shrinking the cells.
const WEEKS_NARROW = 26;
const WEEKS_WIDE = 52;
const NARROW_GAP = 2;
const WIDE_GAP = 1;

function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function levelFor(tokens: number, max: number): number {
  if (tokens <= 0) return 0;
  if (max <= 0) return 1;
  return Math.min(4, Math.max(1, Math.ceil((tokens / max) * 4)));
}

function monthLabel(date: Date, language: Language): string {
  try {
    return new Intl.DateTimeFormat(
      language === "zh" ? "zh-CN" : "en-US",
      { month: "short" },
    ).format(date);
  } catch {
    return `${date.getMonth() + 1}`;
  }
}

export function ActivityHeatmap({ dailyTokens }: { dailyTokens: Record<string, TokenCounts> }) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t, language } = useI18n();
  const [width, setWidth] = useState(0);
  const weeks = width >= 520 ? WEEKS_WIDE : WEEKS_NARROW;
  const gap = weeks === WEEKS_WIDE ? WIDE_GAP : NARROW_GAP;

  const cellSize = width > 0
    ? Math.max(3, Math.min(12, Math.floor((width - gap * (weeks - 1)) / weeks)))
    : 8;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setDate(today.getDate() - today.getDay() - (weeks - 1) * 7);

  const columns: Array<Array<{ key: string; tokens: number; future: boolean }>> = [];
  let max = 0;
  let activeDays = 0;
  for (let week = 0; week < weeks; week += 1) {
    const column: Array<{ key: string; tokens: number; future: boolean }> = [];
    for (let day = 0; day < 7; day += 1) {
      const date = new Date(start);
      date.setDate(start.getDate() + week * 7 + day);
      const tokens = date > today ? 0 : sumTokenCounts(dailyTokens[dateKey(date)]);
      if (tokens > 0) {
        activeDays += 1;
        if (tokens > max) max = tokens;
      }
      column.push({
        key: dateKey(date),
        tokens,
        future: date > today,
      });
    }
    columns.push(column);
  }

  const fill = (level: number) => level === 0 ? theme.colors.track : theme.colors.success;
  const opacity = (level: number) => level === 0 ? 1 : [0, 0.22, 0.45, 0.7, 1][level];

  const gridWidth = cellSize * weeks + gap * (weeks - 1);
  const firstOfMonthInWeek = (week: number): Date | null => {
    for (let day = 0; day < 7; day += 1) {
      const date = new Date(start);
      date.setDate(start.getDate() + week * 7 + day);
      if (date.getDate() === 1) return date;
    }
    return null;
  };
  const firstWeekMonth = firstOfMonthInWeek(0);
  const monthLabels: Array<{ index: number; label: string }> = [
    { index: 0, label: monthLabel(firstWeekMonth ?? start, language) },
  ];
  let lastLabelIndex = 0;
  for (let week = 1; week < weeks; week += 1) {
    const firstOfMonth = firstOfMonthInWeek(week);
    if (!firstOfMonth) continue;
    // The last two columns have no room for a label before the card edge, and
    // labels closer than three weeks would overlap on a phone.
    if (week > weeks - 3 || week - lastLabelIndex < 3) continue;
    lastLabelIndex = week;
    monthLabels.push({ index: week, label: monthLabel(firstOfMonth, language) });
  }

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.range}>{t("me.activityRange", { weeks })}</Text>
        <Text style={styles.days}>{t("me.activityDays", { days: activeDays })}</Text>
      </View>
      <View
        style={styles.gridWrap}
        onLayout={(event) => {
          const next = Math.round(event.nativeEvent.layout.width);
          if (next > 0 && next !== width) setWidth(next);
        }}
      >
        <View style={[styles.monthRow, { width: gridWidth }]}>
          {monthLabels.map(({ index, label }) => (
            <Text
              key={`${index}-${label}`}
              style={[styles.monthLabel, { left: index * (cellSize + gap) }]}
            >
              {label}
            </Text>
          ))}
        </View>
        <View style={[styles.grid, { gap, width: gridWidth }]}>
          {columns.map((column, columnIndex) => (
            <View key={column[0]?.key ?? columnIndex} style={[styles.column, { gap }]}>
              {column.map((day) => {
                const level = levelFor(day.tokens, max);
                return (
                  <View
                    key={day.key}
                    style={[
                      styles.cell,
                      {
                        width: cellSize,
                        height: cellSize,
                        borderRadius: Math.max(1, Math.min(2, cellSize / 4)),
                        backgroundColor: day.future ? "transparent" : fill(level),
                        opacity: day.future ? 0 : opacity(level),
                      },
                    ]}
                  />
                );
              })}
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  card: {
    gap: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.md,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: THEME.spacing.md,
  },
  range: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  days: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  gridWrap: {
    alignItems: "center",
  },
  monthRow: {
    height: 14,
    position: "relative",
    marginBottom: 2,
  },
  monthLabel: {
    position: "absolute",
    top: 0,
    fontSize: 10,
    fontWeight: "500",
    color: theme.colors.textMuted,
  },
  grid: {
    flexDirection: "row",
  },
  column: {},
  cell: {
    backgroundColor: theme.colors.track,
  },
});
