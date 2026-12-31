const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatterCache = new Map<string, Intl.DateTimeFormat>();
const MAX_SEARCH_MINUTES = 60 * 24 * 366 * 5;

export interface CronSpec {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

function parseField(raw: string, min: number, max: number, name: string): Set<number> {
  const values = new Set<number>();
  for (const segment of raw.split(",")) {
    const part = segment.trim();
    if (!part) throw new Error(`Empty ${name} field in cron expression.`);
    const [rangePart, stepPart] = part.split("/");
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) <= 0) {
        throw new Error(`Invalid ${name} step in cron expression "${part}".`);
      }
      step = Number(stepPart);
    }
    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (/^\d+$/.test(rangePart ?? "")) {
      start = Number(rangePart);
      end = stepPart !== undefined ? max : start;
    } else {
      const match = /^(\d+)-(\d+)$/.exec(rangePart ?? "");
      if (!match) throw new Error(`Invalid ${name} field "${part}" in cron expression.`);
      start = Number(match[1]);
      end = Number(match[2]);
    }
    if (start < min || end > max || start > end) {
      throw new Error(`Cron ${name} field "${part}" is outside ${min}-${max}.`);
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values;
}

export function parseCron(expression: string): CronSpec {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error("Cron expression must have 5 fields: minute hour day-of-month month day-of-week.");
  }
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = fields as [string, string, string, string, string];
  const minute = parseField(minuteRaw, 0, 59, "minute");
  const hour = parseField(hourRaw, 0, 23, "hour");
  const dom = parseField(domRaw, 1, 31, "day-of-month");
  const month = parseField(monthRaw, 1, 12, "month");
  const rawDow = parseField(dowRaw, 0, 7, "day-of-week");
  const dow = new Set([...rawDow].map((value) => (value === 7 ? 0 : value)));
  return { minute, hour, dom, month, dow, domRestricted: domRaw !== "*", dowRestricted: dowRaw !== "*" };
}

export function validateTimezone(timezone: string | undefined): void {
  if (!timezone || timezone === "UTC") return;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new Error(`Invalid timezone "${timezone}".`);
  }
}

function zoneFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

interface ClockParts {
  month: number;
  day: number;
  hour: number;
  minute: number;
  dow: number;
}

function clockParts(date: Date, timezone: string | undefined): ClockParts {
  if (!timezone || timezone === "UTC") {
    return {
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      dow: date.getUTCDay(),
    };
  }
  const parts: Record<string, string> = {};
  for (const part of zoneFormatter(timezone).formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return {
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    dow: WEEKDAY_INDEX[parts.weekday ?? "Sun"] ?? 0,
  };
}

function matches(spec: CronSpec, date: Date, timezone: string | undefined): boolean {
  const parts = clockParts(date, timezone);
  if (!spec.month.has(parts.month)) return false;
  if (!spec.hour.has(parts.hour)) return false;
  if (!spec.minute.has(parts.minute)) return false;
  const domMatch = spec.dom.has(parts.day);
  const dowMatch = spec.dow.has(parts.dow);
  if (spec.domRestricted && spec.dowRestricted) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

/** Next matching minute strictly after `after`. Absent timezone means UTC. */
export function nextRunAfter(expression: string, after: Date, timezone?: string): Date {
  const spec = parseCron(expression);
  validateTimezone(timezone);
  let candidate = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000;
  for (let step = 0; step < MAX_SEARCH_MINUTES; step += 1) {
    const date = new Date(candidate);
    if (matches(spec, date, timezone)) return date;
    candidate += 60_000;
  }
  throw new Error(`Cron expression "${expression}" has no upcoming run time.`);
}
