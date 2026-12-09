export interface ExportMetrics {
  /** Full content height in CSS points. */
  height: number;
  /** Bottom offsets of the blocks that are safe to cut below, in CSS points. */
  blocks: number[];
}

export interface SliceRange {
  start: number;
  end: number;
}

/**
 * Pick slice boundaries from the live document's block bottoms.
 *
 * A slice closes at the first block bottom at or after `targetHeight`, so a
 * paragraph, list row or table row is never cut in half. A single block taller
 * than the target simply becomes one taller slice.
 */
export function planSlices(
  metrics: ExportMetrics,
  targetHeight: number,
): SliceRange[] {
  const height = Math.max(0, metrics.height);
  if (height < 1) return [];
  const blocks = [...new Set(metrics.blocks)]
    .filter((value) => Number.isFinite(value) && value > 0 && value < height)
    .sort((a, b) => a - b);
  blocks.push(height);

  const ranges: SliceRange[] = [];
  let start = 0;
  for (const boundary of blocks) {
    if (boundary <= start) continue;
    if (boundary - start >= targetHeight) {
      ranges.push({ start, end: boundary });
      start = boundary;
    }
  }
  if (start < height) ranges.push({ start, end: height });
  return ranges;
}

/** Native takes a flat [start, end, start, end, …] array over the bridge. */
export function flattenRanges(ranges: SliceRange[]): number[] {
  return ranges.flatMap((range) => [range.start, range.end]);
}
