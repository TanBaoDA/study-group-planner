export type Availability = Record<string, number[]>;
export type Respondent = { id: string; name: string; availability: Availability };
export type Match = { date: string; start: number; end: number };
export type AvailabilityRange = { start: number; end: number };

export const SLOT_MINUTES = 15;

export const DEFAULT_DATES = [
  "2026-09-21",
  "2026-09-22",
  "2026-09-23",
  "2026-09-24",
  "2026-09-25",
  "2026-09-28",
  "2026-09-29",
  "2026-09-30",
];

/**
 * Is this quarter-hour open for meeting on this date? `open` holds the organiser's
 * open slots per date; without it, the daily window from start to end applies.
 */
export function isOpenSlot(
  date: string,
  slot: number,
  start: number,
  end: number,
  open?: Availability,
) {
  if (open) return (open[date] || []).includes(slot);
  return slot * SLOT_MINUTES >= start && slot * SLOT_MINUTES < end;
}

/** Longest run of open time on a date, in minutes. */
export function longestOpenMinutes(slots: number[]) {
  const sorted = [...new Set(slots)].sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  sorted.forEach((slot, i) => {
    run = i > 0 && slot === sorted[i - 1] + 1 ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best * SLOT_MINUTES;
}

/** Dates whose open times have no single stretch long enough for the session. */
export function datesTooShort(dates: string[], duration: number, open: Availability) {
  return dates.filter((date) => longestOpenMinutes(open[date] || []) < duration);
}

export function timeLabel(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function durationError(raw: string): string | null {
  if (!raw.trim()) return "Enter a session duration.";
  if (!/^\d+$/.test(raw.trim())) return "Enter a whole number of minutes.";
  const value = Number(raw);
  if (value < SLOT_MINUTES || value > 1440) return "Choose a duration from 15 to 1440 minutes.";
  if (value % SLOT_MINUTES !== 0) return "Use 15-minute increments, such as 45, 90 or 300.";
  return null;
}

export function durationDescription(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  const converted = hours
    ? `${hours} ${hours === 1 ? "hour" : "hours"}${remaining ? ` ${remaining} min` : ""}`
    : `${minutes} min`;
  return `${minutes} minutes · ${converted}`;
}

export function parseClockTime(raw: string, allowEndOfDay = false): number | null {
  if (!/^\d{1,2}:\d{2}$/.test(raw.trim())) return null;
  const [hours, minutes] = raw.trim().split(":").map(Number);
  if (allowEndOfDay && hours === 24 && minutes === 0) return 1440;
  if (hours > 23 || minutes < 0 || minutes > 59 || minutes % SLOT_MINUTES !== 0) return null;
  return hours * 60 + minutes;
}

/**
 * Reads a typed time and rounds it to the nearest quarter-hour.
 * Accepts "17", "930", "1730", "17:30", "17.30" or "17h30"; "17:07" becomes 17:00 and
 * "17:08" becomes 17:15. Returns null when it is not a time of day.
 */
export function roundClockTime(raw: string, allowEndOfDay = false): number | null {
  const match = raw
    .trim()
    .toLowerCase()
    .match(/^(\d{1,2})(?:[:.h]?(\d{2}))?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] || 0);
  if (hours > 24 || minutes > 59 || (hours === 24 && minutes > 0)) return null;
  const rounded = Math.round((hours * 60 + minutes) / SLOT_MINUTES) * SLOT_MINUTES;
  return allowEndOfDay ? rounded : Math.min(rounded, 1440 - SLOT_MINUTES);
}

// toLocaleDateString builds a new formatter on every call, which is slow when every grid
// cell needs a label (hundreds per render). Reuse one formatter per set of options and
// remember the labels already made.
const formatters = new Map<string, Intl.DateTimeFormat>();
const labels = new Map<string, string>();

export function dateLabel(date: string, options: Intl.DateTimeFormatOptions = {}) {
  const optionsKey = JSON.stringify(options);
  const key = `${date}|${optionsKey}`;
  let label = labels.get(key);
  if (label === undefined) {
    let formatter = formatters.get(optionsKey);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat("en-GB", options);
      formatters.set(optionsKey, formatter);
    }
    label = formatter.format(new Date(`${date}T12:00:00`));
    labels.set(key, label);
  }
  return label;
}

export function slotsBetween(start: number, end: number) {
  return Array.from(
    { length: Math.max(0, (end - start) / SLOT_MINUTES) },
    (_, i) => start / SLOT_MINUTES + i,
  );
}

export function availabilityRanges(
  availability: Availability,
  dates: string[],
  start = 0,
  end = 1440,
  open?: Availability,
) {
  return dates.flatMap((date) => {
    const slots = [
      ...new Set(
        (availability[date] || []).filter((slot) => isOpenSlot(date, slot, start, end, open)),
      ),
    ].sort((a, b) => a - b);
    if (!slots.length) return [];
    const ranges: AvailabilityRange[] = [];
    let first = slots[0];
    let previous = first;
    for (const slot of slots.slice(1)) {
      if (slot === previous + 1) {
        previous = slot;
        continue;
      }
      ranges.push({ start: first * SLOT_MINUTES, end: (previous + 1) * SLOT_MINUTES });
      first = slot;
      previous = slot;
    }
    ranges.push({ start: first * SLOT_MINUTES, end: (previous + 1) * SLOT_MINUTES });
    return [{ date, ranges }];
  });
}

export function exampleResponses(dates: string[]): Respondent[] {
  const first = dates[0] || DEFAULT_DATES[0];
  const shared = dates[1] || first;
  return [
    {
      id: "sofia",
      name: "Sofia Chen",
      availability: {
        [first]: slotsBetween(600, 660),
        [shared]: slotsBetween(780, 900),
      },
    },
    {
      id: "luca",
      name: "Luca Rossi",
      availability: {
        [first]: slotsBetween(960, 1020),
        [shared]: slotsBetween(840, 960),
      },
    },
    {
      id: "you",
      name: "Alex Morgan",
      availability: {
        [first]: slotsBetween(540, 600),
        [shared]: slotsBetween(840, 900),
      },
    },
  ];
}

export function findMatches(
  responses: Respondent[],
  dates: string[],
  duration: number,
  start: number,
  end: number,
  open?: Availability,
): Match[] {
  if (
    !responses.length ||
    !Number.isInteger(duration) ||
    duration < SLOT_MINUTES ||
    duration > 1440 ||
    duration % SLOT_MINUTES !== 0
  )
    return [];
  const matches: Match[] = [];
  const from = open ? 0 : start;
  const to = open ? 1440 : end;
  for (const date of dates) {
    for (let candidate = from; candidate + duration <= to; candidate += SLOT_MINUTES) {
      const slots = slotsBetween(candidate, candidate + duration);
      if (
        slots.every((slot) => isOpenSlot(date, slot, start, end, open)) &&
        responses.every((person) =>
          slots.every((slot) => (person.availability[date] || []).includes(slot)),
        )
      ) {
        matches.push({ date, start: candidate, end: candidate + duration });
      }
    }
  }
  return matches;
}

/**
 * The earliest time on the candidate dates when every respondent is free.
 * The block is extended for as long as everyone stays free, so its length tells the
 * organiser how much shared time there is ("Everyone has 30 minutes free"), even when
 * it is shorter than the planned session.
 */
export function findEarliestSharedTime(
  responses: Respondent[],
  dates: string[],
  start: number,
  end: number,
  open?: Availability,
): Match | null {
  if (!responses.length) return null;
  const firstSlot = open ? 0 : Math.ceil(start / SLOT_MINUTES);
  const lastSlot = open ? 1440 / SLOT_MINUTES : Math.floor(end / SLOT_MINUTES);
  for (const date of [...dates].sort()) {
    let blockStart: number | null = null;
    for (let slot = firstSlot; slot < lastSlot; slot++) {
      const everyoneFree =
        isOpenSlot(date, slot, start, end, open) &&
        responses.every((person) => (person.availability[date] || []).includes(slot));
      if (everyoneFree && blockStart === null) blockStart = slot;
      if (!everyoneFree && blockStart !== null) {
        return { date, start: blockStart * SLOT_MINUTES, end: slot * SLOT_MINUTES };
      }
    }
    if (blockStart !== null) {
      return { date, start: blockStart * SLOT_MINUTES, end: lastSlot * SLOT_MINUTES };
    }
  }
  return null;
}

export function countSlots(
  availability: Availability,
  dates: string[],
  start: number,
  end: number,
  open?: Availability,
) {
  return dates.reduce(
    (total, date) =>
      total +
      (availability[date] || []).filter((slot) => isOpenSlot(date, slot, start, end, open)).length,
    0,
  );
}

/** The ISO date `days` days after `date` (negative for before). */
export function shiftDate(date: string, days: number) {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** Week number (counting Monday-based weeks) and weekday (0 = Monday) of an ISO date. */
function weekCell(date: string) {
  // Midnight UTC, so the day count is exact (noon would round up to the next day).
  const days = Date.parse(`${date}T00:00:00Z`) / 86_400_000;
  // 1 January 1970 was a Thursday, so shift by 3 to make weeks start on Monday.
  return { week: Math.floor((days + 3) / 7), weekday: (days + 3) % 7 };
}

/**
 * The days in the calendar rectangle between two days: the same weekdays, in every week
 * from the first to the last. Works across months, like dragging in a scrolling calendar.
 */
export function datesInRectangle(a: string, b: string) {
  const [from, to] = [weekCell(a), weekCell(b)];
  const [firstDay, lastDay] = a <= b ? [a, b] : [b, a];
  const loWeekday = Math.min(from.weekday, to.weekday);
  const hiWeekday = Math.max(from.weekday, to.weekday);
  const out: string[] = [];
  let day = shiftDate(firstDay, -weekCell(firstDay).weekday);
  const end = shiftDate(lastDay, 6 - weekCell(lastDay).weekday);
  while (day <= end) {
    const { weekday } = weekCell(day);
    if (weekday >= loWeekday && weekday <= hiWeekday) out.push(day);
    day = shiftDate(day, 1);
  }
  return out;
}

/**
 * How far a scroll box should scroll by itself (px per frame) while something is dragged
 * at `position` along one axis whose visible part runs from `min` to `max`: negative near
 * or past `min`, positive near or past `max`, 0 in the middle, faster closer to the edge.
 */
export function edgeScrollSpeed(position: number, min: number, max: number, zone = 36, maxSpeed = 20) {
  const z = Math.min(zone, (max - min) / 3);
  if (position < min + z) return -Math.min(maxSpeed, Math.ceil((min + z - position) / 6));
  if (position > max - z) return Math.min(maxSpeed, Math.ceil((position - (max - z)) / 6));
  return 0;
}
