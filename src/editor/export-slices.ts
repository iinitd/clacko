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
 * A slice closes at the last block bottom that still fits in `targetHeight`,
 * so two things hold: a paragraph, list row or table row is never cut in half,
 * and every slice stays inside the card's window. Cards that are shorter than
 * the window leave whitespace instead of shrinking their text, which is what
 * keeps the type the same size on every card.
 *
 * A single block taller than the target cannot be cut and has to stand alone;
 * that card is the only one whose content overflows.
 */
export function planSlices(
  metrics: ExportMetrics,
  targetHeight: number,
): SliceRange[] {
  const height = Math.max(0, metrics.height);
  if (height < 1) return [];
  const target = Math.max(1, targetHeight);
  const blocks = [...new Set(metrics.blocks)]
    .filter((value) => Number.isFinite(value) && value > 0 && value < height)
    .sort((a, b) => a - b);
  blocks.push(height);

  const ranges: SliceRange[] = [];
  let start = 0;
  let index = 0;
  while (start < height) {
    while (index < blocks.length && blocks[index]! <= start) index += 1;
    let end = -1;
    for (let i = index; i < blocks.length; i += 1) {
      const boundary = blocks[i]!;
      if (boundary - start > target) break;
      end = boundary;
    }
    if (end < 0) {
      // Nothing ends inside the window: cut at the target anyway. A card that
      // overruns its window has to shrink its type, which is worse than one
      // block continuing on the next card.
      end = Math.min(blocks[index] ?? height, start + target);
    }
    ranges.push({ start, end });
    start = end;
  }
  return ranges;
}

/**
 * Native takes flat `y, height` pairs, one per slice. The range's `start` is
 * where the print begins and `end - start` is how much of the page it covers.
 */
export function flattenRanges(ranges: SliceRange[]): number[] {
  return ranges.flatMap((range) => [range.start, range.end - range.start]);
}
