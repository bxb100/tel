// Zero-dependency cron parser supporting both 6-field (sec min hour dom mon dow,
// matching Rust `cron` crate) and standard 5-field (min hour dom mon dow) expressions.

const MONTH_NAMES: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const DOW_NAMES: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

export interface CronSchedule {
  seconds: Set<number>;
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseField(
  raw: string,
  min: number,
  max: number,
  names?: Record<string, number>,
  normalizeSevenToZero = false,
): { values: Set<number>; wildcard: boolean } {
  const token = raw.trim().toUpperCase();
  if (!token) {
    throw new Error("empty cron field");
  }

  const wildcard = token === "*" || token === "?";
  const values = new Set<number>();

  for (const part of token.split(",")) {
    const [rangePart, stepPart, ...extra] = part.split("/");
    if (extra.length > 0 || !rangePart) {
      throw new Error(`invalid cron segment \`${part}\``);
    }

    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`invalid cron step \`${stepPart}\``);
    }

    let start: number;
    let end: number;

    if (rangePart === "*" || rangePart === "?") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [loStr, hiStr, ...rest] = rangePart.split("-");
      if (rest.length > 0 || !loStr || !hiStr) {
        throw new Error(`invalid cron range \`${rangePart}\``);
      }
      start = parseAtom(loStr, min, max, names, normalizeSevenToZero);
      end = parseAtom(hiStr, min, max, names, normalizeSevenToZero);
      if (start > end) {
        throw new Error(`cron range start > end in \`${rangePart}\``);
      }
    } else {
      start = parseAtom(rangePart, min, max, names, normalizeSevenToZero);
      end = stepPart !== undefined ? max : start;
    }

    for (let v = start; v <= end; v += step) {
      values.add(normalizeSevenToZero && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) {
    throw new Error(`cron field \`${raw}\` matched no values`);
  }

  return { values, wildcard };
}

function parseAtom(
  raw: string,
  min: number,
  max: number,
  names?: Record<string, number>,
  allowSeven = false,
): number {
  if (names && raw in names) {
    return names[raw]!;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`invalid cron value \`${raw}\``);
  }
  const value = Number(raw);
  const upper = allowSeven ? Math.max(max, 7) : max;
  if (value < min || value > upper) {
    throw new Error(`cron value ${value} out of range [${min}, ${max}]`);
  }
  return allowSeven && value === 7 ? 0 : value;
}

export function parseCron(expression: string): CronSchedule {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5 && fields.length !== 6) {
    throw new Error(
      `invalid cron expression \`${expression}\`: expected 5 or 6 fields, got ${fields.length}`,
    );
  }

  const [secRaw, minRaw, hourRaw, domRaw, monRaw, dowRaw] =
    fields.length === 6
      ? (fields as [string, string, string, string, string, string])
      : ["0", ...(fields as [string, string, string, string, string])];

  const seconds = parseField(secRaw, 0, 59);
  const minutes = parseField(minRaw, 0, 59);
  const hours = parseField(hourRaw, 0, 23);
  const daysOfMonth = parseField(domRaw, 1, 31);
  const months = parseField(monRaw, 1, 12, MONTH_NAMES);
  const daysOfWeek = parseField(dowRaw, 0, 6, DOW_NAMES, true);

  return {
    seconds: seconds.values,
    minutes: minutes.values,
    hours: hours.values,
    daysOfMonth: daysOfMonth.values,
    months: months.values,
    daysOfWeek: daysOfWeek.values,
    domWildcard: daysOfMonth.wildcard,
    dowWildcard: daysOfWeek.wildcard,
  };
}

export function validateCron(expression: string): void {
  parseCron(expression);
}

/**
 * Computes the next UTC Date strictly after `from` matching `expression`.
 */
export function nextCronDate(
  expression: string,
  from: Date = new Date(),
): Date {
  const schedule = parseCron(expression);
  const next = new Date(from.getTime());
  next.setUTCMilliseconds(0);
  next.setUTCSeconds(next.getUTCSeconds() + 1);

  const maxYear = next.getUTCFullYear() + 5;

  while (next.getUTCFullYear() <= maxYear) {
    const month = next.getUTCMonth() + 1;
    if (!schedule.months.has(month)) {
      next.setUTCMonth(next.getUTCMonth() + 1, 1);
      next.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const dom = next.getUTCDate();
    const dow = next.getUTCDay();
    const domMatch = schedule.daysOfMonth.has(dom);
    const dowMatch = schedule.daysOfWeek.has(dow);
    const dayMatches =
      schedule.domWildcard && schedule.dowWildcard
        ? true
        : schedule.domWildcard
          ? dowMatch
          : schedule.dowWildcard
            ? domMatch
            : domMatch || dowMatch;

    if (!dayMatches) {
      next.setUTCDate(dom + 1);
      next.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const hour = next.getUTCHours();
    if (!schedule.hours.has(hour)) {
      next.setUTCHours(hour + 1, 0, 0, 0);
      continue;
    }

    const minute = next.getUTCMinutes();
    if (!schedule.minutes.has(minute)) {
      next.setUTCMinutes(minute + 1, 0, 0);
      continue;
    }

    const second = next.getUTCSeconds();
    if (!schedule.seconds.has(second)) {
      next.setUTCSeconds(second + 1, 0);
      continue;
    }

    return next;
  }

  throw new Error(`cron expression \`${expression}\` has no upcoming trigger`);
}
