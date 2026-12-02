import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const code = ts.transpileModule(readFileSync(new URL("./planner.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
}).outputText;
const {
  DEFAULT_DATES,
  exampleResponses,
  availabilityRanges,
  findMatches,
  findEarliestSharedTime,
  datesTooShort,
  longestOpenMinutes,
  slotsBetween,
  countSlots,
  timeLabel,
  durationError,
  durationDescription,
  parseClockTime,
  roundClockTime,
  shiftDate,
  datesInRectangle,
  edgeScrollSpeed,
} = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const day = DEFAULT_DATES[1];

test("recovery: three respondents do not share 90 minutes, but share 14:00–15:00", () => {
  const responses = exampleResponses(DEFAULT_DATES);
  assert.deepEqual(findMatches(responses, DEFAULT_DATES, 90, 480, 1320), []);
  assert.deepEqual(findMatches(responses, DEFAULT_DATES, 60, 480, 1320), [
    { date: day, start: 840, end: 900 },
  ]);
});

test("a match requires every respondent for every quarter-hour, not only the start", () => {
  const responses = [
    { id: "a", availability: { [day]: [56, 57, 58, 59] } },
    { id: "b", availability: { [day]: [56, 58, 59] } },
  ];
  assert.deepEqual(findMatches(responses, [day], 60, 480, 1320), []);
  assert.equal(findMatches(responses, [day], 15, 480, 1320).length, 3);
});

test("no respondents never yields an everyone-available result", () => {
  assert.deepEqual(findMatches([], DEFAULT_DATES, 90, 0, 1440), []);
});

test("date filtering and survey window bound all matches", () => {
  const responses = [{ id: "a", availability: { [day]: slotsBetween(780, 960) } }];
  assert.deepEqual(findMatches(responses, [day], 60, 840, 900), [
    { date: day, start: 840, end: 900 },
  ]);
  assert.deepEqual(findMatches(responses, [DEFAULT_DATES[0]], 60, 480, 1320), []);
});

test("longer contiguous windows return all valid 15-minute-aligned starts", () => {
  const responses = [{ id: "a", availability: { [day]: slotsBetween(840, 960) } }];
  assert.deepEqual(
    findMatches(responses, [day], 60, 480, 1320).map((m) => m.start),
    [840, 855, 870, 885, 900],
  );
});

test("selection totals ignore dates and times outside the event", () => {
  assert.equal(countSlots({ [day]: [31, 32, 33, 88], extra: [40] }, [day], 480, 1320), 2);
  assert.equal(timeLabel(1440), "24:00");
});

test("a displayed response snapshot is unaffected by later submissions", () => {
  const responses = exampleResponses(DEFAULT_DATES);
  const snapshot = structuredClone(responses);
  responses[2].availability[day] = [];
  assert.equal(findMatches(snapshot, DEFAULT_DATES, 60, 480, 1320).length, 1);
  assert.equal(findMatches(responses, DEFAULT_DATES, 60, 480, 1320).length, 0);
});

test("duration validation accepts directly entered long sessions and both boundaries", () => {
  for (const value of ["15", "45", "90", "300", "1440"]) assert.equal(durationError(value), null);
  for (const value of ["", "0", "14", "20", "44", "300.5", "1500", "-15", "abc"]) {
    assert.equal(typeof durationError(value), "string", value);
  }
  assert.equal(durationDescription(300), "300 minutes · 5 hours");
  assert.equal(durationDescription(90), "90 minutes · 1 hour 30 min");
  assert.equal(durationDescription(45), "45 minutes · 45 min");
});

test("editable clock times require actual quarter-hour times without rounding", () => {
  assert.equal(parseClockTime("08:00"), 480);
  assert.equal(parseClockTime("08:15"), 495);
  assert.equal(parseClockTime("8:30"), 510);
  assert.equal(parseClockTime("08:45"), 525);
  assert.equal(parseClockTime("22:00"), 1320);
  assert.equal(parseClockTime("24:00", true), 1440);
  for (const value of ["24:00", "08:10", "25:00", "08:60", "800", ""]) {
    assert.equal(parseClockTime(value), null, value);
  }
});

test("a full-day session is supported and longer or invalid durations never match", () => {
  const responses = [{ id: "all-day", availability: { [day]: slotsBetween(0, 1440) } }];
  assert.deepEqual(findMatches(responses, [day], 1440, 0, 1440), [
    { date: day, start: 0, end: 1440 },
  ]);
  for (const duration of [1500, NaN, 20, 0]) {
    assert.deepEqual(findMatches(responses, [day], duration, 0, 1440), []);
  }
});

test("individual availability merges consecutive quarter-hours into date ranges", () => {
  assert.deepEqual(
    availabilityRanges(
      {
        [DEFAULT_DATES[0]]: [36, 37, 38, 39, 40, 56, 57, 58, 59],
        [day]: [40, 41, 42, 43, 44, 45, 46, 47],
      },
      DEFAULT_DATES,
      480,
      1320,
    ),
    [
      {
        date: DEFAULT_DATES[0],
        ranges: [
          { start: 540, end: 615 },
          { start: 840, end: 900 },
        ],
      },
      { date: day, ranges: [{ start: 600, end: 720 }] },
    ],
  );
  assert.deepEqual(availabilityRanges({}, DEFAULT_DATES, 480, 1320), []);
});

test("earliest shared time: the first block where everyone is free, at its full length", () => {
  const responses = exampleResponses(DEFAULT_DATES);
  // The 90-minute session does not fit, but everyone has 60 minutes free on day 2.
  assert.deepEqual(findEarliestSharedTime(responses, DEFAULT_DATES, 480, 1320), {
    date: day,
    start: 840,
    end: 900,
  });
});

test("earliest shared time prefers the earliest date, then the earliest time", () => {
  const first = DEFAULT_DATES[0];
  const responses = [
    { id: "a", availability: { [first]: slotsBetween(900, 930), [day]: slotsBetween(480, 600) } },
    { id: "b", availability: { [first]: slotsBetween(600, 960), [day]: slotsBetween(480, 600) } },
  ];
  assert.deepEqual(findEarliestSharedTime(responses, [day, first], 480, 1320), {
    date: first,
    start: 900,
    end: 930,
  });
});

test("earliest shared time is cut to the survey window and is null when nobody overlaps", () => {
  const responses = [{ id: "a", availability: { [day]: slotsBetween(420, 540) } }];
  assert.deepEqual(findEarliestSharedTime(responses, [day], 480, 1320), {
    date: day,
    start: 480,
    end: 540,
  });
  assert.deepEqual(findEarliestSharedTime(responses, [day], 0, 450), {
    date: day,
    start: 420,
    end: 450,
  });
  const apart = [
    { id: "a", availability: { [day]: slotsBetween(480, 540) } },
    { id: "b", availability: { [day]: slotsBetween(540, 600) } },
  ];
  assert.equal(findEarliestSharedTime(apart, [day], 480, 1320), null);
  assert.equal(findEarliestSharedTime([], DEFAULT_DATES, 0, 1440), null);
});

test("organiser's open times: dates are searched only inside their open slots", () => {
  const first = DEFAULT_DATES[0];
  const all = slotsBetween(0, 1440);
  const responses = [{ id: "a", availability: { [first]: all, [day]: all } }];
  // First date open 09:00–10:00 and 14:00–16:00; second date closed all day.
  const open = { [first]: [...slotsBetween(540, 600), ...slotsBetween(840, 960)], [day]: [] };
  assert.deepEqual(
    findMatches(responses, [first, day], 60, 480, 1320, open).map((m) => m.start),
    [540, 840, 855, 870, 885, 900],
  );
  assert.deepEqual(findEarliestSharedTime(responses, [first, day], 480, 1320, open), {
    date: first,
    start: 540,
    end: 600,
  });
  assert.equal(countSlots(responses[0].availability, [first, day], 480, 1320, open), 12);
  assert.deepEqual(availabilityRanges(responses[0].availability, [first], 0, 1440, open), [
    {
      date: first,
      ranges: [
        { start: 540, end: 600 },
        { start: 840, end: 960 },
      ],
    },
  ]);
});

test("a date is too short when no single open stretch fits the session", () => {
  const open = {
    a: [...slotsBetween(540, 600), ...slotsBetween(840, 900)],
    b: slotsBetween(0, 120),
  };
  assert.equal(longestOpenMinutes(open.a), 60);
  assert.deepEqual(datesTooShort(["a", "b", "c"], 90, open), ["a", "c"]);
  assert.deepEqual(datesTooShort(["a", "b"], 60, open), []);
});

test("typed times are rounded to the nearest quarter-hour", () => {
  assert.equal(roundClockTime("17:07"), 1020);
  assert.equal(roundClockTime("17:08"), 1035);
  assert.equal(roundClockTime("17"), 1020);
  assert.equal(roundClockTime("930"), 570);
  assert.equal(roundClockTime("1753"), 1080);
  assert.equal(roundClockTime("17.20"), 1035);
  assert.equal(roundClockTime("17h52"), 1065);
  assert.equal(roundClockTime("8:00"), 480);
  assert.equal(roundClockTime("23:55", true), 1440);
  assert.equal(roundClockTime("23:55"), 1425);
  assert.equal(roundClockTime("24:00", true), 1440);
  for (const value of ["", "abc", "25:00", "17:60", "24:30", "1:2:3"]) {
    assert.equal(roundClockTime(value, true), null, value);
  }
});

test("dragging in the scrolling calendar selects a rectangle of days, across months", () => {
  // Wed 30 Sept to Fri 2 Oct 2026: same week, crosses into October.
  assert.deepEqual(datesInRectangle("2026-09-30", "2026-10-02"), [
    "2026-09-30",
    "2026-10-01",
    "2026-10-02",
  ]);
  // Mon 28 Sept to Tue 6 Oct: Mondays and Tuesdays of two weeks, in either drag direction.
  const expected = ["2026-09-28", "2026-09-29", "2026-10-05", "2026-10-06"];
  assert.deepEqual(datesInRectangle("2026-09-28", "2026-10-06"), expected);
  assert.deepEqual(datesInRectangle("2026-10-06", "2026-09-28"), expected);
  // Tue 6 Oct back to Mon 28 Sept diagonally the other way gives the same rectangle.
  assert.deepEqual(datesInRectangle("2026-10-05", "2026-09-29"), expected);
  assert.deepEqual(datesInRectangle("2026-09-21", "2026-09-21"), ["2026-09-21"]);
  assert.equal(shiftDate("2026-09-30", 2), "2026-10-02");
  assert.equal(shiftDate("2027-01-01", -1), "2026-12-31");
});

test("dragging the calendar into Sunday keeps Monday-first weeks", () => {
  // Tue 8 Sept to Sun 20 Sept: Tue to Sun of both weeks, not Sun to Tue.
  assert.deepEqual(datesInRectangle("2026-09-08", "2026-09-20"), [
    "2026-09-08", "2026-09-09", "2026-09-10", "2026-09-11", "2026-09-12", "2026-09-13",
    "2026-09-15", "2026-09-16", "2026-09-17", "2026-09-18", "2026-09-19", "2026-09-20",
  ]);
  // Sun 6 Sept to Mon 7 Sept: two weeks, the whole row between them.
  assert.equal(datesInRectangle("2026-09-06", "2026-09-07").length, 14);
});

test("the calendar scrolls by itself only near its edges while dragging", () => {
  assert.equal(edgeScrollSpeed(200, 0, 400), 0);
  assert.ok(edgeScrollSpeed(5, 0, 400) < 0);
  assert.ok(edgeScrollSpeed(398, 0, 400) > 0);
  assert.equal(edgeScrollSpeed(2000, 0, 400, 36, 6), 6);
});
