import { Icon } from "./components/Icons";
import { DurationStepper } from "./components/PlannerControls";
import * as backend from "./backend";
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  DEFAULT_DATES,
  SLOT_MINUTES,
  availabilityRanges,
  countSlots,
  dateLabel,
  datesInRectangle,
  datesTooShort,
  edgeScrollSpeed,
  roundClockTime,
  shiftDate,
  exampleResponses,
  findEarliestSharedTime,
  findMatches,
  slotsBetween,
  timeLabel,
  type Availability,
  type Respondent,
} from "./planner";

type View = "create" | "share" | "availability" | "results";

function Button({
  children,
  onClick,
  variant = "primary",
  disabled = false,
  type = "button",
  className = "",
  "aria-expanded": ariaExpanded,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "secondary" | "text";
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
  "aria-expanded"?: boolean;
}) {
  return (
    <button
      type={type}
      aria-expanded={ariaExpanded}
      onClick={onClick}
      disabled={disabled}
      className={`btn btn-${variant} ${className}`}
    >
      {children}
    </button>
  );
}

function EventSummary({
  title,
  dates,
  duration,
}: {
  title: string;
  dates: string[];
  duration: number;
}) {
  return (
    <div className="event-summary">
      <div>
        <strong>{title || "Untitled study session"}</strong>
        <p>
          <span>{dates.length} candidate dates</span>
          <span>{duration} minutes</span>
          <span>Europe/Amsterdam</span>
        </p>
      </div>
    </div>
  );
}

type Insets = { top?: number; left?: number };
type EdgeScroll = {
  /** A drag started inside the box. */
  begin: () => void;
  /** The pointer moved (call from a window `pointermove` while dragging). */
  track: (x: number, y: number) => void;
  /** The drag ended or was cancelled. */
  end: () => void;
};

/**
 * Lets a drag reach past what a scroll box shows. While dragging near or past an edge the box
 * scrolls by itself; after every move or scroll (auto or mouse wheel) `follow` gets the pointer
 * position kept inside the visible area, so the drag can extend to whatever is under it now.
 * `insets` reserves sticky headers (top) and sticky label columns (left); `maxSpeed` caps the
 * auto-scroll in px per frame (lower for small boxes, so it doesn't overshoot).
 */
function useEdgeScroll(
  ref: RefObject<HTMLElement | null>,
  follow: (x: number, y: number) => void,
  { insets, maxSpeed = 20 }: { insets?: (box: HTMLElement) => Insets; maxSpeed?: number } = {},
): EdgeScroll {
  const latest = useRef({ follow, insets, maxSpeed });
  latest.current = { follow, insets, maxSpeed };
  const state = useRef({
    active: false,
    pointer: null as { x: number; y: number } | null,
    frame: 0,
  });

  const api = useRef<(EdgeScroll & { followPointer: () => void }) | null>(null);
  if (!api.current) {
    const area = (box: HTMLElement) => {
      const rect = box.getBoundingClientRect();
      const { top = 0, left = 0 } = latest.current.insets?.(box) ?? {};
      const x0 = rect.left + box.clientLeft;
      const y0 = rect.top + box.clientTop;
      return {
        left: x0 + left,
        top: y0 + top,
        right: x0 + box.clientWidth,
        bottom: y0 + box.clientHeight,
      };
    };
    const followPointer = () => {
      const box = ref.current;
      const p = state.current.pointer;
      if (!box || !p || !state.current.active) return;
      const a = area(box);
      latest.current.follow(
        Math.min(Math.max(p.x, a.left + 2), a.right - 2),
        Math.min(Math.max(p.y, a.top + 2), a.bottom - 2),
      );
    };
    const tick = () => {
      const s = state.current;
      if (!s.active) return;
      const box = ref.current;
      // Only scroll once the pointer has moved, so a long press near the edge stays a click.
      if (box && s.pointer) {
        const a = area(box);
        const { maxSpeed: cap } = latest.current;
        const dx = edgeScrollSpeed(s.pointer.x, a.left, a.right, undefined, cap);
        const dy = edgeScrollSpeed(s.pointer.y, a.top, a.bottom, undefined, cap);
        if (dx || dy) box.scrollBy(dx, dy);
      }
      s.frame = requestAnimationFrame(tick);
    };
    api.current = {
      followPointer,
      begin() {
        const s = state.current;
        cancelAnimationFrame(s.frame);
        s.active = true;
        s.pointer = null;
        s.frame = requestAnimationFrame(tick);
      },
      track(x, y) {
        if (!state.current.active) return;
        state.current.pointer = { x, y };
        followPointer();
      },
      end() {
        const s = state.current;
        s.active = false;
        s.pointer = null;
        cancelAnimationFrame(s.frame);
      },
    };
  }

  useEffect(() => {
    const box = ref.current;
    const current = api.current!;
    if (!box) return;
    box.addEventListener("scroll", current.followPointer);
    return () => {
      box.removeEventListener("scroll", current.followPointer);
      current.end();
    };
  }, [ref]);

  return api.current;
}

const MONTHS_SHOWN = 12;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const isoDate = (year: number, month: number, day: number) =>
  `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

/**
 * Twelve months stacked in one scroll box. Click a day to add or remove it; drag to add
 * (or, starting on a picked day, remove) the rectangle of days between the start and the
 * current day, also into the next months: the box scrolls by itself at its edge.
 */
function MonthPicker({
  dates,
  editing = [],
  onChange,
  locked = false,
}: {
  dates: string[];
  /** Days whose blocks are selected to edit in the grid. */
  editing?: string[];
  onChange: (dates: string[]) => void;
  /** After the first response the dates can't change (see D1); days can still be focused and read. */
  locked?: boolean;
}) {
  // Start at the month of the earliest picked day (September 2026 in the demo),
  // or at this month when nothing is picked yet.
  const [first] = useState(() => {
    const earliest = [...dates].sort()[0];
    if (!earliest) {
      const now = new Date();
      return { year: now.getFullYear(), month: now.getMonth() };
    }
    const [year, month] = earliest.split("-").map(Number);
    return { year, month: month - 1 };
  });
  const firstDate = isoDate(first.year, first.month, 1);
  const lastDay = new Date(first.year, first.month + MONTHS_SHOWN, 0);
  const lastDate = isoDate(lastDay.getFullYear(), lastDay.getMonth(), lastDay.getDate());
  const [focusDay, setFocusDay] = useState(() => [...dates].sort()[0] ?? firstDate);
  const tabDay = focusDay >= firstDate && focusDay <= lastDate ? focusDay : firstDate;
  const scrollRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    anchor: string;
    last: string;
    selecting: boolean;
    original: string[];
  } | null>(null);
  const latest = useRef(onChange);
  latest.current = onChange;
  const applyDrag = (day: string) => {
    const state = drag.current;
    if (!state || state.last === day) return;
    state.last = day;
    const next = new Set(state.original);
    for (const date of datesInRectangle(state.anchor, day)) {
      if (date < firstDate || date > lastDate) continue;
      if (state.selecting) next.add(date);
      else next.delete(date);
    }
    latest.current([...next].sort());
  };
  const edge = useEdgeScroll(
    scrollRef,
    (x, y) => {
      const over = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-month-date]")
        ?.dataset.monthDate;
      if (over) applyDrag(over);
    },
    {
      // Keep the sticky weekday row and month name out of the drag area.
      insets: (box) => ({
        top:
          (box.querySelector<HTMLElement>(".month-weekdays")?.offsetHeight ?? 0) +
          (box.querySelector<HTMLElement>(".month-title")?.offsetHeight ?? 0),
      }),
      maxSpeed: 6, // about one month per second: easy to stop on the right week
    },
  );
  useEffect(() => {
    const move = (e: PointerEvent) => edge.track(e.clientX, e.clientY);
    const stop = () => {
      drag.current = null;
      edge.end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [edge]);
  // Arrow keys move between days, across months.
  const moveFocus = (e: KeyboardEvent, date: string) => {
    const step = (
      { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>
    )[e.key];
    if (!step) return;
    e.preventDefault();
    const next = shiftDate(date, step);
    if (next < firstDate || next > lastDate) return;
    setFocusDay(next);
    scrollRef.current?.querySelector<HTMLElement>(`[data-month-date="${next}"]`)?.focus();
  };
  return (
    <div className={`month-picker ${locked ? "is-locked" : ""}`}>
      <div
        className="month-scroll"
        ref={scrollRef}
        role="group"
        aria-label="Calendar, scroll for more months"
      >
        <div className="month-weekdays" aria-hidden="true">
          {WEEKDAYS.map((day) => (
            <span className="weekday" key={day}>
              {day}
            </span>
          ))}
        </div>
        {Array.from({ length: MONTHS_SHOWN }, (_, index) => {
          const monthStart = new Date(first.year, first.month + index, 1);
          const year = monthStart.getFullYear();
          const month = monthStart.getMonth();
          const start = (monthStart.getDay() + 6) % 7;
          const days = new Date(year, month + 1, 0).getDate();
          const name = monthStart.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
          return (
            <section className="month-block" key={name} aria-label={name}>
              <div className="month-title">{name}</div>
              <div className="month-grid">
                {Array.from({ length: start }, (_, i) => (
                  <span key={`blank-${i}`} />
                ))}
                {Array.from({ length: days }, (_, i) => {
                  const date = isoDate(year, month, i + 1);
                  const selected = dates.includes(date);
                  const isEditing = selected && editing.includes(date);
                  return (
                    <button
                      type="button"
                      key={date}
                      data-month-date={date}
                      tabIndex={date === tabDay ? 0 : -1}
                      className={`month-day ${selected ? "is-selected" : ""} ${isEditing ? "is-editing" : ""} ${(start + i) % 7 > 4 ? "weekend" : ""}`}
                      aria-label={`${dateLabel(date, { day: "numeric", month: "long", year: "numeric" })}${locked ? (selected ? ", picked" : "") : selected ? ", picked. Click to remove" : ". Click to add"}`}
                      aria-pressed={selected}
                      aria-disabled={locked || undefined}
                      onFocus={() => setFocusDay(date)}
                      onKeyDown={(e) => moveFocus(e, date)}
                      onPointerDown={(e) => {
                        if (e.button !== 0 || locked) return;
                        e.preventDefault();
                        e.currentTarget.releasePointerCapture?.(e.pointerId);
                        drag.current = {
                          anchor: date,
                          last: "",
                          selecting: !selected,
                          original: dates,
                        };
                        applyDrag(date);
                        edge.begin();
                      }}
                      onClick={(e) => {
                        // Pointer clicks are handled by the drag above; this keeps the keyboard working.
                        if (e.detail === 0 && !locked)
                          onChange(
                            selected ? dates.filter((d) => d !== date) : [...dates, date].sort(),
                          );
                      }}
                    >
                      {i + 1}
                      {selected && <span className="date-dot" />}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      <div className="month-bottom">
        <span className="month-legend">
          <span>
            <i className="legend-box selected" />
            Picked
          </span>
          {editing.length > 0 && (
            <span>
              <i className="legend-box editing" />
              Selected to edit
            </span>
          )}
        </span>
        <strong>
          {dates.length} {dates.length === 1 ? "date" : "dates"} picked
        </strong>
      </div>
    </div>
  );
}

type HoursEdit = {
  /** True for "every date"; otherwise the blocks clicked in the grid. */
  all: boolean;
  blocks: { date: string; start: number; end: number }[];
  from: number;
  to: number;
};

const shortDateLabel = (date: string) =>
  dateLabel(date, { weekday: "short", day: "numeric", month: "short" });

/**
 * The bar above a time grid: idle, it explains how to type exact hours and offers an
 * "all dates" action and Undo; with blocks selected, it shows From/To steppers.
 * Used by the organiser's open times (Create) and the participant's free times.
 */
function HoursBar({
  label,
  editing,
  onEdit,
  onApply,
  onRemove,
  allTitle,
  allNote,
  allApply,
  idleAction,
  undo,
  onUndo,
}: {
  label: string;
  editing: HoursEdit | null;
  onEdit: (next: HoursEdit | null) => void;
  onApply: (from: number, to: number) => void;
  onRemove: () => void;
  allTitle: string;
  allNote: string;
  allApply: string;
  idleAction: ReactNode;
  undo: { label: string } | null;
  onUndo: () => void;
}) {
  return (
    <div
      className={`hours-bar ${editing ? "is-open" : ""}`}
      role="region"
      aria-label={label}
      onKeyDown={(e) => {
        if (!editing) return;
        if (e.key === "Escape") onEdit(null);
        if (e.key === "Enter") {
          // Read both fields as typed, so "17 Tab 22 Enter" works in one go.
          const [from, to] = [
            ...e.currentTarget.querySelectorAll<HTMLInputElement>(".time-stepper input"),
          ].map((input) => roundClockTime(input.value, true));
          if (from != null && to != null) onApply(from, to);
        }
      }}
    >
      {editing ? (
        <>
          <div className="hours-bar-title">
            <strong>
              {editing.all
                ? allTitle
                : editing.blocks.length === 1
                  ? `Hours for ${shortDateLabel(editing.blocks[0].date)}, ${timeLabel(editing.blocks[0].start)}–${timeLabel(editing.blocks[0].end)}`
                  : `Hours for ${editing.blocks.length} blocks`}
            </strong>
            <span>{editing.all ? allNote : "Click more blocks to change them together."}</span>
            <button
              type="button"
              className="icon-btn hours-bar-close"
              aria-label="Close without changing"
              onClick={() => onEdit(null)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
          <div className="hours-bar-fields">
            <TimeStepper
              key={`from-${editing.all}`}
              id="hours-from"
              label="From"
              value={editing.from}
              min={0}
              max={1425}
              onChange={(v) =>
                onEdit({
                  ...editing,
                  from: v,
                  to: editing.to <= v ? v + SLOT_MINUTES : editing.to,
                })
              }
            />
            <TimeStepper
              key={`to-${editing.all}`}
              id="hours-to"
              label="To"
              value={editing.to}
              min={editing.from + SLOT_MINUTES}
              max={1440}
              onChange={(v) => onEdit({ ...editing, to: v })}
            />
            <div className="day-editor-actions">
              <Button
                onClick={() => onApply(editing.from, editing.to)}
                disabled={editing.to <= editing.from}
              >
                <Icon name="check" size={16} />
                {editing.all
                  ? allApply
                  : editing.blocks.length > 1
                    ? `Apply to ${editing.blocks.length} blocks`
                    : "Apply"}
              </Button>
              {!editing.all && (
                <Button variant="secondary" onClick={onRemove}>
                  <Icon name="close" size={14} />
                  {editing.blocks.length > 1 ? "Remove blocks" : "Remove block"}
                </Button>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="hours-bar-title">
            <strong>Type exact hours</strong>
            <span>Click a block (or several) to edit its hours. Double-click removes it.</span>
          </div>
          <div className="hours-bar-fields">
            {idleAction}
            {undo && (
              <p className="undo-toast" role="status">
                {undo.label}
                <button type="button" className="link-btn" onClick={onUndo}>
                  Undo
                </button>
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function TimeStepper({
  id,
  label,
  value,
  onChange,
  min,
  max,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
}) {
  const [draft, setDraft] = useState(timeLabel(value));
  const [error, setError] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    setDraft(timeLabel(value));
    setError(false);
  }, [value]);
  const commit = () => {
    const typed = roundClockTime(draft, true);
    if (typed === null) {
      setError(true);
      return;
    }
    // Round to the nearest quarter-hour and keep it inside the allowed range.
    const minutes = Math.min(max, Math.max(min, typed));
    setError(false);
    setNote(draft.trim() !== timeLabel(minutes) ? `Set to ${timeLabel(minutes)}` : "");
    onChange(minutes);
    setDraft(timeLabel(minutes));
  };
  return (
    <div className={`time-stepper ${error ? "has-error" : ""}`}>
      <label htmlFor={id}>{label}</label>
      <button
        type="button"
        className="icon-btn"
        aria-label={`${label} 15 minutes earlier`}
        disabled={value - SLOT_MINUTES < min}
        onClick={() => onChange(value - SLOT_MINUTES)}
      >
        <Icon name="minus" size={14} />
      </button>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={draft}
        aria-invalid={error}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(false);
          setNote("");
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
          // Arrow keys step by 15 minutes, like the −/+ buttons.
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const next = value + (e.key === "ArrowUp" ? SLOT_MINUTES : -SLOT_MINUTES);
            if (next >= min && next <= max) onChange(next);
          }
        }}
      />
      <button
        type="button"
        className="icon-btn"
        aria-label={`${label} 15 minutes later`}
        disabled={value + SLOT_MINUTES > max}
        onClick={() => onChange(value + SLOT_MINUTES)}
      >
        <Icon name="plus" size={14} />
      </button>
      {(error || note) && (
        <p className="stepper-note" role={error ? "alert" : "status"}>
          {error ? "Type a time such as 17, 1730 or 17:30." : note}
        </p>
      )}
    </div>
  );
}

/**
 * A function whose identity never changes but always runs the latest `fn`. Passing these to
 * the memoised grid lets it skip re-rendering hundreds of cells on unrelated changes (typing
 * a name or a title), without ever calling an out-of-date callback.
 */
function useStableCallback<Args extends unknown[], Result>(fn: (...args: Args) => Result) {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: Args) => latest.current(...args), []);
}

const OPEN_TIMES_LABELS = {
  selected: "Open for meeting",
  empty: "Closed",
  hint: "Drag to open or close · Double-click a block to remove it · × removes a date",
};

const LOCKED_TIMES_LABELS = { ...OPEN_TIMES_LABELS, hint: "Locked after the first response" };

/** 22 quarter-hours -> "5 h 30 min". */
function formatHours(slots: number) {
  const minutes = slots * SLOT_MINUTES;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

// Pretend network time for create, save and results. Long enough to see the spinner, short
// enough that the prototype does not feel slow (it used to be 650–850 ms).
const FAKE_NETWORK_MS = 300;

const clockNow = () =>
  new Date().toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Amsterdam",
  });

const AvailabilityCalendar = memo(function AvailabilityCalendar({
  dates,
  start,
  end,
  value,
  onChange,
  readOnly = false,
  disabled = false,
  open,
  scrollTo = 720,
  onBlockClick,
  isEditing,
  onRemoveDate,
  dateNote,
  onBlockDoubleClick,
  labels,
}: {
  dates: string[];
  start: number;
  end: number;
  value: Availability;
  onChange?: (value: Availability) => void;
  readOnly?: boolean;
  disabled?: boolean;
  /** Organiser's open slots per date; other cells are closed (grey, not selectable). */
  open?: Availability;
  /** Time (minutes) to scroll to when the grid opens. */
  scrollTo?: number;
  /** Single click (no drag) on a selected cell, e.g. to type that block's times. */
  onBlockClick?: (date: string, slot: number) => void;
  /** Cells of the blocks selected to edit (shown in a lighter shade). */
  isEditing?: (date: string, slot: number) => boolean;
  /** Shows a × on each date heading that removes the date. */
  onRemoveDate?: (date: string) => void;
  dateNote?: (date: string) => string | null;
  onBlockDoubleClick?: (date: string, slot: number) => void;
  labels?: { selected: string; empty: string; hint: string };
}) {
  const isOpen = (date: string, slot: number) => !open || (open[date] || []).includes(slot);
  const scrollRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    date: string;
    start: number;
    selecting: boolean;
    original: Availability;
    last: string;
    /** True until the pointer leaves the first cell; a release then counts as a click. */
    pending: boolean;
    click?: () => void;
  } | null>(null);
  const clickTimer = useRef(0);
  // All dates sit side by side; the grid scrolls sideways when they don't fit.
  const visibleDates = dates;
  const rows = slotsBetween(start, end);
  const [sideways, setSideways] = useState({ canLeft: false, canRight: false });
  const measureSideways = () => {
    const box = scrollRef.current;
    if (!box) return;
    const canLeft = box.scrollLeft > 1;
    const canRight = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
    setSideways((current) =>
      current.canLeft === canLeft && current.canRight === canRight
        ? current
        : { canLeft, canRight },
    );
  };
  useEffect(() => {
    measureSideways();
    window.addEventListener("resize", measureSideways);
    return () => window.removeEventListener("resize", measureSideways);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dates.length]);
  const scrollDates = (direction: number) => {
    const box = scrollRef.current;
    if (!box) return;
    const column = box.querySelector<HTMLElement>(".date-heading")?.offsetWidth ?? 120;
    const corner = box.querySelector<HTMLElement>(".calendar-corner")?.offsetWidth ?? 0;
    // Move by the dates that fit on screen, minus one so the last one stays in view.
    const step = Math.max(1, Math.floor((box.clientWidth - corner) / column) - 1) * column;
    box.scrollBy({ left: direction * step, behavior: "smooth" });
  };
  // While dragging, follow the pointer, and scroll by itself near the grid's edges.
  const followGrid = (x: number, y: number) => {
    const state = drag.current;
    if (!state) return;
    const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-date][data-slot]");
    if (!cell?.dataset.date || !cell.dataset.slot) return;
    const slot = Number(cell.dataset.slot);
    // Moving to another cell turns a pending click into a drag.
    if (state.pending && (cell.dataset.date !== state.date || slot !== state.start)) {
      state.pending = false;
    }
    if (!state.pending) applyDrag(cell.dataset.date, slot);
  };
  const edge = useEdgeScroll(scrollRef, (x, y) => followGrid(x, y), {
    insets: (box) => ({
      top: box.querySelector<HTMLElement>(".calendar-corner")?.offsetHeight ?? 0,
      left: box.querySelector<HTMLElement>(".calendar-corner")?.offsetWidth ?? 0,
    }),
    maxSpeed: 14,
  });
  useEffect(() => {
    const move = (e: PointerEvent) => edge.track(e.clientX, e.clientY);
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, [edge]);
  useEffect(() => {
    // Put the first useful time at the top, measured from the rendered rows (so zoom, fonts
    // and screen size can't shift it), and again after the layout settles.
    const scrollToFirstTime = () => {
      const box = scrollRef.current;
      if (!box) return;
      const row = box.querySelector<HTMLElement>(
        `[data-slot="${Math.floor(scrollTo / SLOT_MINUTES)}"]`,
      );
      const header = box.querySelector<HTMLElement>(".calendar-corner")?.offsetHeight ?? 0;
      if (!row) return;
      const offset =
        row.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      box.scrollTop = Math.max(0, offset - header);
    };
    scrollToFirstTime();
    const frame = requestAnimationFrame(scrollToFirstTime);
    const late = window.setTimeout(scrollToFirstTime, 250);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(late);
    };
  }, [start, scrollTo]);
  useEffect(() => {
    const stop = (e: PointerEvent) => {
      const state = drag.current;
      drag.current = null;
      edge.end();
      if (e.type === "pointerup" && state?.pending) state.click?.();
    };
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, []);
  const applyDrag = (date: string, slot: number) => {
    const state = drag.current;
    const key = `${date}|${slot}`;
    if (!state || state.last === key || !onChange) return;
    state.last = key;
    const from = dates.indexOf(state.date);
    const to = dates.indexOf(date);
    if (from === -1 || to === -1) return;
    const lo = Math.min(state.start, slot);
    const hi = Math.max(state.start, slot);
    const next = { ...state.original };
    for (const currentDate of dates.slice(Math.min(from, to), Math.max(from, to) + 1)) {
      const slots = new Set(state.original[currentDate] || []);
      for (let s = lo; s <= hi; s++) {
        if (state.selecting && isOpen(currentDate, s)) slots.add(s);
        else if (!state.selecting) slots.delete(s);
      }
      next[currentDate] = [...slots].sort((a, b) => a - b);
    }
    onChange(next);
  };
  // Row handlers keep one identity (see useStableCallback), so unchanged rows can skip
  // re-rendering while a drag only changes a few of them.
  const rowDoubleClick = useStableCallback((date: string, cellSlot: number) => {
    window.clearTimeout(clickTimer.current);
    onBlockDoubleClick?.(date, cellSlot);
  });
  const rowPointerStart = useStableCallback((date: string, slot: number) => {
    const selected = (value[date] || []).includes(slot);
    const state: NonNullable<typeof drag.current> = {
      date,
      start: slot,
      selecting: !selected,
      original: value,
      last: "",
      pending: Boolean(onBlockClick),
    };
    drag.current = state;
    edge.begin();
    if (!onBlockClick) {
      applyDrag(date, slot);
      return;
    }
    state.click = () => {
      if (selected) {
        // Wait briefly, so a double-click can remove the block instead.
        window.clearTimeout(clickTimer.current);
        clickTimer.current = window.setTimeout(() => onBlockClick(date, slot), 300);
      } else {
        drag.current = { ...state, pending: false };
        applyDrag(date, slot);
        drag.current = null;
      }
    };
  });
  const rowToggle = useStableCallback((date: string, slot: number) => {
    const current = value[date] || [];
    if (onBlockClick && current.includes(slot)) {
      onBlockClick(date, slot);
      return;
    }
    onChange?.({
      ...value,
      [date]: current.includes(slot)
        ? current.filter((s) => s !== slot)
        : [...current, slot].sort((a, b) => a - b),
    });
  });
  return (
    <div className={`availability-calendar ${readOnly ? "read-only" : ""}`}>
      <div className="calendar-toolbar">
        <div className="flex items-center gap-2">
          <strong>
            {visibleDates.length
              ? `${dateLabel(visibleDates[0], { day: "numeric", month: "short" })} – ${dateLabel(visibleDates[visibleDates.length - 1], { day: "numeric", month: "short", year: "numeric" })}`
              : "No dates selected"}
          </strong>
        </div>
        {(sideways.canLeft || sideways.canRight) && (
          <div className="date-pagination">
            <span>{dates.length} dates</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Show earlier dates"
              disabled={!sideways.canLeft}
              onClick={() => scrollDates(-1)}
            >
              <Icon name="left" size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Show later dates"
              disabled={!sideways.canRight}
              onClick={() => scrollDates(1)}
            >
              <Icon name="right" size={16} />
            </button>
          </div>
        )}
      </div>
      <div
        className="calendar-scroll"
        ref={scrollRef}
        tabIndex={0}
        onScroll={measureSideways}
        aria-label="Availability calendar, scroll to see more times and dates"
      >
        <div
          className="time-grid"
          style={{
            gridTemplateColumns: `var(--time-column, 86px) repeat(${Math.max(1, visibleDates.length)}, minmax(var(--date-column, 112px), 1fr))`,
          }}
          onPointerMove={readOnly ? undefined : (e) => followGrid(e.clientX, e.clientY)}
        >
          <div className="calendar-corner">
            <span>Time</span>
          </div>
          {visibleDates.map((date) => {
            const note = dateNote?.(date);
            return (
              <div className={`date-heading ${onRemoveDate ? "removable" : ""}`} key={date}>
                <span>{dateLabel(date, { weekday: "short" })}</span>
                <strong>
                  {dateLabel(date, { day: "numeric" })}
                  <small>{dateLabel(date, { month: "short" })}</small>
                </strong>
                {note && <em className="date-note">{note}</em>}
                {onRemoveDate && (
                  <button
                    type="button"
                    className="remove-date"
                    aria-label={`Remove ${dateLabel(date, { weekday: "long", day: "numeric", month: "long" })}`}
                    title="Remove this date"
                    onClick={() => onRemoveDate(date)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
            );
          })}
          {rows.map((slot) => (
            <CalendarRow
              key={slot}
              slot={slot}
              dates={visibleDates}
              emptyColumns={0}
              value={value}
              readOnly={readOnly}
              disabled={disabled}
              isOpen={isOpen}
              isEditing={isEditing}
              onBlockDoubleClick={onBlockDoubleClick ? rowDoubleClick : undefined}
              onPointerStart={rowPointerStart}
              onToggle={rowToggle}
            />
          ))}
        </div>
      </div>
      <div className="calendar-legend">
        <div>
          <span>
            <i className="legend-box selected" />
            {labels?.selected ?? (readOnly ? "Available" : "Your availability")}
          </span>
          <span>
            <i className="legend-box" />
            {labels?.empty ?? "Not selected"}
          </span>
          {open && (
            <span>
              <i className="legend-box closed" />
              Outside the organiser's times
            </span>
          )}
        </div>
        <span>{labels?.hint ?? (readOnly ? "Read-only availability" : "")}</span>
      </div>
    </div>
  );
});

type CalendarRowProps = {
  slot: number;
  dates: string[];
  emptyColumns: number;
  value: Availability;
  readOnly: boolean;
  disabled: boolean;
  isOpen: (date: string, slot: number) => boolean;
  isEditing?: (date: string, slot: number) => boolean;
  onBlockDoubleClick?: (date: string, slot: number) => void;
  onPointerStart: (date: string, slot: number) => void;
  onToggle: (date: string, slot: number) => void;
};

const CalendarRow = memo(function CalendarRow({
  slot,
  dates,
  emptyColumns,
  value,
  readOnly,
  disabled,
  isOpen,
  isEditing,
  onBlockDoubleClick,
  onPointerStart,
  onToggle,
}: CalendarRowProps) {
  const minutes = slot * SLOT_MINUTES;
  const isQuarterHour = minutes % 30 !== 0;
  return (
    <>
      <div
        className={`time-label ${minutes % 60 === 30 ? "half-hour" : ""} ${isQuarterHour ? "quarter-hour" : ""}`}
      >
        {isQuarterHour ? "" : timeLabel(minutes)}
      </div>
      {dates.map((date) => {
        if (!isOpen(date, slot)) {
          return (
            <div
              key={date}
              className={`time-cell closed ${isQuarterHour ? "quarter-hour" : ""}`}
              data-date={date}
              data-slot={slot}
              aria-label={`${dateLabel(date, { weekday: "long", day: "numeric", month: "long" })}, ${timeLabel(minutes)}, outside the organiser's times`}
            />
          );
        }
        const selected = (value[date] || []).includes(slot);
        const begins = selected && !(value[date] || []).includes(slot - 1);
        const ends = selected && !(value[date] || []).includes(slot + 1);
        const label = `${dateLabel(date, { weekday: "long", day: "numeric", month: "long" })}, ${timeLabel(minutes)} to ${timeLabel(minutes + SLOT_MINUTES)}, ${selected ? "available" : "not selected"}`;
        const className = `time-cell ${isQuarterHour ? "quarter-hour" : ""} ${selected ? "selected" : ""} ${begins ? "range-start" : ""} ${ends ? "range-end" : ""} ${selected && isEditing?.(date, slot) ? "is-editing" : ""}`;
        const content = (
          <>
            {begins && (
              <span>
                {timeLabel(minutes)}
                <Icon name="check" size={12} />
              </span>
            )}
            {ends && !begins && (
              <span className="range-end-label">{timeLabel(minutes + SLOT_MINUTES)}</span>
            )}
          </>
        );
        return readOnly ? (
          <div
            key={date}
            className={className}
            aria-label={label}
            data-date={date}
            data-slot={slot}
          >
            {content}
          </div>
        ) : (
          <button
            key={date}
            type="button"
            className={className}
            disabled={disabled}
            aria-label={label}
            aria-pressed={selected}
            data-date={date}
            data-slot={slot}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.releasePointerCapture?.(e.pointerId);
              onPointerStart(date, slot);
            }}
            onClick={(e) => {
              if (e.detail === 0) onToggle(date, slot);
            }}
            onDoubleClick={onBlockDoubleClick ? () => onBlockDoubleClick(date, slot) : undefined}
          >
            {content}
          </button>
        );
      })}
      {Array.from({ length: emptyColumns }, (_, index) => (
        <div key={`empty-${index}`} className="time-cell empty-date-column" aria-hidden="true" />
      ))}
    </>
  );
}, sameRow);

/** A row only needs to redraw when something shown in its own cells changed. */
function sameRow(a: CalendarRowProps, b: CalendarRowProps) {
  if (
    a.slot !== b.slot ||
    a.emptyColumns !== b.emptyColumns ||
    a.readOnly !== b.readOnly ||
    a.disabled !== b.disabled ||
    a.onBlockDoubleClick !== b.onBlockDoubleClick ||
    a.onPointerStart !== b.onPointerStart ||
    a.onToggle !== b.onToggle ||
    a.dates.length !== b.dates.length
  ) {
    return false;
  }
  const { slot } = b;
  return b.dates.every((date, i) => {
    if (a.dates[i] !== date) return false;
    if (a.isOpen(date, slot) !== b.isOpen(date, slot)) return false;
    const before = a.value[date] || [];
    const after = b.value[date] || [];
    if (before === after)
      return Boolean(a.isEditing?.(date, slot)) === Boolean(b.isEditing?.(date, slot));
    return (
      [slot - 1, slot, slot + 1].every((s) => before.includes(s) === after.includes(s)) &&
      Boolean(a.isEditing?.(date, slot)) === Boolean(b.isEditing?.(date, slot))
    );
  });
}

// The organiser's steps. Availability is the participant's page (and optional for the organiser),
// so it has no step in this bar.
const ORGANISER_STEPS: { id: View; label: string }[] = [
  { id: "create", label: "Create event" },
  { id: "share", label: "Share link" },
  { id: "results", label: "Results" },
];

const VIEWS: { id: View; label: string }[] = [
  { id: "create", label: "Create event" },
  { id: "share", label: "Share event" },
  { id: "availability", label: "Availability" },
  { id: "results", label: "Results" },
];

export default function App() {
  const initialView = new URLSearchParams(window.location.search).get("view") as View;
  // Prototype helpers (example data, demo scenarios) only show with ?demo=1, for user tests and
  // presentations. Shared links never carry it, so participants see the clean page.
  const [demoMode] = useState(() => new URLSearchParams(window.location.search).has("demo"));
  // Live mode: events and answers are stored in Supabase. Demo mode (?demo=1) or a build without
  // database keys keeps everything in memory with example people, as in the prototype.
  const live = Boolean(backend.supabase) && !demoMode;
  const [eventId, setEventId] = useState<string | null>(() =>
    live ? new URLSearchParams(window.location.search).get("event") : null,
  );
  const [manageToken, setManageToken] = useState<string | null>(() => {
    if (!live) return null;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("event");
    return params.get("manage") ?? (id ? backend.loadManage(id) : null);
  });
  const [responseCount, setResponseCount] = useState(0);
  const [eventLoading, setEventLoading] = useState(() => live && Boolean(eventId));
  const [eventError, setEventError] = useState("");
  // What this person last submitted, for the confirmation page.
  const [submitted, setSubmitted] = useState<Availability | null>(null);
  // Live: a participant has the event link but not the organiser's private manage token.
  // They only ever see the Availability page; Create, Share and Results are the organiser's.
  const participantOnly = live && Boolean(eventId) && !manageToken;
  const [view, setView] = useState<View>(() => {
    const wanted = VIEWS.some((v) => v.id === initialView) ? initialView : "create";
    // Live: without an event link there is nothing to share or show yet.
    if (live && !new URLSearchParams(window.location.search).get("event")) return "create";
    if (participantOnly) return "availability";
    return wanted;
  });
  // A real event starts blank; the demo (?demo=1) keeps its example event.
  const [title, setTitle] = useState(live ? "" : "Microeconomics study session");
  const [dates, setDates] = useState<string[]>(live ? [] : DEFAULT_DATES);
  const [start, setStart] = useState(480);
  const [end, setEnd] = useState(1320);
  const [duration, setDuration] = useState(90);
  const [durationValid, setDurationValid] = useState(true);
  const [durationControlKey, setDurationControlKey] = useState(0);
  const [created, setCreated] = useState(
    live ? Boolean(eventId) : Boolean(initialView) && initialView !== "create",
  );
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [copied, setCopied] = useState("");
  const [copyError, setCopyError] = useState("");
  const [name, setName] = useState("");
  const [availability, setAvailability] = useState<Availability>({});
  const [saveState, setSaveState] = useState<"idle" | "editing" | "saving" | "saved" | "error">(
    "idle",
  );
  const [saveError, setSaveError] = useState("");
  const [responses, setResponses] = useState<Respondent[]>(() =>
    live ? [] : exampleResponses(DEFAULT_DATES).slice(0, 2),
  );
  const [snapshot, setSnapshot] = useState<Respondent[] | null>(null);
  const [updatedAt, setUpdatedAt] = useState("");
  const [loadingResults, setLoadingResults] = useState(false);
  const [resultsError, setResultsError] = useState(false);
  const [individualOpen, setIndividualOpen] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  // The organiser opened Availability from Share ("Add my own times"): show a way back.
  const [ownTimes, setOwnTimes] = useState(false);
  const [failSave, setFailSave] = useState(false);
  const [failResults, setFailResults] = useState(false);
  // The participant's own hours bar: blocks of free time clicked in the grid, and Undo.
  const [freeEditing, setFreeEditing] = useState<HoursEdit | null>(null);
  const [freeUndo, setFreeUndo] = useState<{ label: string; before: Availability } | null>(null);
  const [openOverrides, setOpenOverrides] = useState<Availability>({});
  // Blocks selected in the grid to type their hours, or every date ("Set hours for all dates").
  const [editing, setEditing] = useState<HoursEdit | null>(null);
  const [undo, setUndo] = useState<{
    label: string;
    before: { dates: string[]; overrides: Availability; start: number; end: number };
  } | null>(null);
  const windowStart = start;
  const windowEnd = end;
  // The organiser's open times for every candidate date: the default daily times,
  // unless the organiser painted or typed other times for that date.
  const openTimes = useMemo<Availability>(() => {
    const defaults = slotsBetween(windowStart, windowEnd);
    return Object.fromEntries(dates.map((date) => [date, openOverrides[date] ?? defaults]));
  }, [dates, openOverrides, windowStart, windowEnd]);
  const allOpen = dates.flatMap((d) => openTimes[d]);
  const gridStart = allOpen.length ? Math.min(...allOpen) * SLOT_MINUTES : windowStart;
  const gridEnd = allOpen.length ? (Math.max(...allOpen) + 1) * SLOT_MINUTES : windowEnd;
  const setDateOpen = (date: string, slots: number[]) =>
    setOpenOverrides((current) => ({ ...current, [date]: [...slots].sort((a, b) => a - b) }));
  const paintOpenTimes = (next: Availability) => {
    setOpenOverrides((current) => {
      const updated = { ...current };
      for (const date of dates) {
        if ((next[date] || []).join() !== (openTimes[date] || []).join()) {
          updated[date] = next[date] || [];
        }
      }
      return updated;
    });
  };
  // The contiguous open block that contains this slot, as slot indexes.
  const blockAt = (date: string, slot: number) => {
    const slots = openTimes[date] || [];
    let first = slot;
    let last = slot;
    while (slots.includes(first - 1)) first--;
    while (slots.includes(last + 1)) last++;
    return { first, last };
  };
  const shortDate = (date: string) =>
    dateLabel(date, { weekday: "short", day: "numeric", month: "short" });
  // Remember the current plan, so the next change can be undone.
  const keepUndo = (label: string) =>
    setUndo({ label, before: { dates, overrides: openOverrides, start, end } });
  const restoreUndo = () => {
    if (!undo) return;
    setDates(undo.before.dates);
    setOpenOverrides(undo.before.overrides);
    setStart(undo.before.start);
    setEnd(undo.before.end);
    setUndo(null);
    setEditing(null);
  };
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 8000);
    return () => window.clearTimeout(timer);
  }, [undo]);
  const removeOpenBlock = (date: string, slot: number) => {
    const slots = openTimes[date] || [];
    if (!slots.includes(slot)) return;
    const { first, last } = blockAt(date, slot);
    setEditing(null);
    keepUndo(
      `Removed ${shortDate(date)} ${timeLabel(first * SLOT_MINUTES)}–${timeLabel((last + 1) * SLOT_MINUTES)}.`,
    );
    setDateOpen(
      date,
      slots.filter((s) => s < first || s > last),
    );
  };
  const removeDate = (date: string) => {
    keepUndo(`Removed ${shortDate(date)}.`);
    setDates(dates.filter((d) => d !== date));
    setEditing(null);
  };
  // Dates picked or unpicked in the calendar. A date picked again starts with the default hours.
  const pickDates = (next: string[]) => {
    setDates(next);
    setOpenOverrides((current) =>
      Object.fromEntries(Object.entries(current).filter(([date]) => next.includes(date))),
    );
    setEditing((current) =>
      current && !current.all
        ? (() => {
            const blocks = current.blocks.filter((b) => next.includes(b.date));
            return blocks.length ? { ...current, blocks } : null;
          })()
        : current,
    );
  };
  // Click a block to type its times; click more blocks to change them together.
  const selectBlock = (date: string, slot: number) => {
    const { first, last } = blockAt(date, slot);
    const block = { date, start: first * SLOT_MINUTES, end: (last + 1) * SLOT_MINUTES };
    if (editing && !editing.all) {
      const same = (b: typeof block) => b.date === block.date && b.start === block.start;
      const blocks = editing.blocks.some(same)
        ? editing.blocks.filter((b) => !same(b))
        : [...editing.blocks, block];
      setEditing(blocks.length ? { ...editing, blocks } : null);
      return;
    }
    setEditing({ all: false, blocks: [block], from: block.start, to: block.end });
  };
  const applyHours = (from: number, to: number) => {
    if (!editing || to <= from) return;
    if (editing.all) {
      keepUndo(`Set ${timeLabel(from)}–${timeLabel(to)} on every date.`);
      setStart(from);
      setEnd(to);
      setOpenOverrides({});
    } else {
      keepUndo(
        editing.blocks.length === 1
          ? `Changed ${shortDate(editing.blocks[0].date)} to ${timeLabel(from)}–${timeLabel(to)}.`
          : `Changed ${editing.blocks.length} blocks to ${timeLabel(from)}–${timeLabel(to)}.`,
      );
      const next: Availability = {};
      for (const block of editing.blocks) {
        const old = slotsBetween(block.start, block.end);
        const slots = next[block.date] ?? openTimes[block.date] ?? [];
        next[block.date] = [
          ...new Set([...slots.filter((s) => !old.includes(s)), ...slotsBetween(from, to)]),
        ];
      }
      for (const [date, slots] of Object.entries(next)) setDateOpen(date, slots);
    }
    setEditing(null);
  };
  const removeSelectedBlocks = () => {
    if (!editing || editing.all) return;
    keepUndo(
      editing.blocks.length === 1
        ? `Removed ${shortDate(editing.blocks[0].date)} ${timeLabel(editing.blocks[0].start)}–${timeLabel(editing.blocks[0].end)}.`
        : `Removed ${editing.blocks.length} blocks.`,
    );
    const next: Availability = {};
    for (const block of editing.blocks) {
      const old = slotsBetween(block.start, block.end);
      next[block.date] = (next[block.date] ?? openTimes[block.date] ?? []).filter(
        (s) => !old.includes(s),
      );
    }
    for (const [date, slots] of Object.entries(next)) setDateOpen(date, slots);
    setEditing(null);
  };
  const isEditingCell = useCallback(
    (date: string, slot: number) =>
      Boolean(
        editing &&
        (editing.all ||
          editing.blocks.some(
            (b) => b.date === date && slot * SLOT_MINUTES >= b.start && slot * SLOT_MINUTES < b.end,
          )),
      ),
    [editing],
  );
  const dateNote = useCallback(
    (date: string) =>
      datesTooShort([date], duration, openTimes).length ? `Under ${duration} min` : null,
    [duration, openTimes],
  );
  // The Create grid redraws hundreds of cells when dates change. Let React draw it at low
  // priority, so dragging across the month calendar stays smooth and the grid catches up.
  const gridNow = useMemo(() => ({ dates, openTimes }), [dates, openTimes]);
  const grid = useDeferredValue(gridNow);
  // Stable callbacks for the memoised grids (see useStableCallback).
  const paintFromGrid = useStableCallback((next: Availability) => {
    setEditing(null);
    paintOpenTimes(next);
  });
  const stableSelectBlock = useStableCallback(selectBlock);
  const stableRemoveOpenBlock = useStableCallback(removeOpenBlock);
  const stableRemoveDate = useStableCallback(removeDate);
  const editingDates = editing ? (editing.all ? dates : editing.blocks.map((b) => b.date)) : [];
  const selectedSlots = countSlots(availability, dates, windowStart, windowEnd, openTimes);
  const isParticipant = view === "availability";
  // What this person submitted, for the confirmation page.
  const submittedAvailability =
    submitted ?? responses.find((r) => r.id === "you")?.availability ?? {};
  const submittedRanges = availabilityRanges(
    submittedAvailability,
    dates,
    windowStart,
    windowEnd,
    openTimes,
  );
  const submittedSlots = countSlots(
    submittedAvailability,
    dates,
    windowStart,
    windowEnd,
    openTimes,
  );
  const currentStep = ORGANISER_STEPS.findIndex((v) => v.id === view);
  const matches = useMemo(
    () => findMatches(snapshot || [], dates, duration, windowStart, windowEnd, openTimes),
    [snapshot, dates, duration, windowStart, windowEnd, openTimes],
  );
  const nearest = useMemo(
    () => findEarliestSharedTime(snapshot || [], dates, windowStart, windowEnd, openTimes),
    [snapshot, dates, windowStart, windowEnd, openTimes],
  );
  const nearestMinutes = nearest ? nearest.end - nearest.start : 0;
  const displayedResponses = snapshot ?? responses;
  // D1: once someone has answered, the candidate dates and open times stay fixed, so every
  // response is about the same times. The title and the session duration can still change.
  const answeredCount = live ? Math.max(responseCount, responses.length) : responses.length;
  const datesLocked = created && answeredCount > 0;
  const startNewEvent = () => {
    if (live) {
      setEventId(null);
      setManageToken(null);
      setResponseCount(0);
      const url = new URL(window.location.href);
      url.search = "?view=create";
      window.history.replaceState(null, "", url);
    }
    setSubmitted(null);
    setCreated(false);
    setResponses([]);
    setSnapshot(null);
    setAvailability({});
    setName("");
    setSaveState("idle");
    setSaveError("");
    setCreateError("");
  };
  const responsesChanged =
    snapshot !== null && JSON.stringify(snapshot) !== JSON.stringify(responses);
  const times = Array.from({ length: 97 }, (_, i) => i * SLOT_MINUTES);
  const busy = creating || loadingResults || saveState === "saving";
  const navigate = (wanted: View) => {
    const next = participantOnly ? "availability" : wanted;
    setView(next);
    const url = new URL(window.location.href);
    url.searchParams.set("view", next);
    window.history.replaceState(null, "", url);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const setSelection = useCallback((next: Availability) => {
    setAvailability(next);
    setSaveState("editing");
    setSaveError("");
  }, []);
  // Participant: the same block editing as the organiser's grid, on their own free times.
  const freeBlockAt = (date: string, slot: number) => {
    const slots = availability[date] || [];
    let first = slot;
    let last = slot;
    while (slots.includes(first - 1)) first--;
    while (slots.includes(last + 1)) last++;
    return { first, last };
  };
  const keepFreeUndo = (label: string) => setFreeUndo({ label, before: availability });
  const restoreFreeUndo = () => {
    if (!freeUndo) return;
    setSelection(freeUndo.before);
    setFreeUndo(null);
    setFreeEditing(null);
  };
  useEffect(() => {
    if (!freeUndo) return;
    const timer = window.setTimeout(() => setFreeUndo(null), 8000);
    return () => window.clearTimeout(timer);
  }, [freeUndo]);
  // Free time can only sit inside the organiser's open times for that date.
  const withinOpen = (date: string, slots: number[]) =>
    slots.filter((s) => (openTimes[date] || []).includes(s));
  const selectFreeBlock = (date: string, slot: number) => {
    const { first, last } = freeBlockAt(date, slot);
    const block = { date, start: first * SLOT_MINUTES, end: (last + 1) * SLOT_MINUTES };
    if (freeEditing && !freeEditing.all) {
      const same = (b: typeof block) => b.date === block.date && b.start === block.start;
      const blocks = freeEditing.blocks.some(same)
        ? freeEditing.blocks.filter((b) => !same(b))
        : [...freeEditing.blocks, block];
      setFreeEditing(blocks.length ? { ...freeEditing, blocks } : null);
      return;
    }
    setFreeEditing({ all: false, blocks: [block], from: block.start, to: block.end });
  };
  const applyFreeHours = (from: number, to: number) => {
    if (!freeEditing || to <= from) return;
    const next: Availability = { ...availability };
    if (freeEditing.all) {
      keepFreeUndo(`Marked ${timeLabel(from)}–${timeLabel(to)} on every date.`);
      for (const date of dates) {
        next[date] = [
          ...new Set([...(next[date] || []), ...withinOpen(date, slotsBetween(from, to))]),
        ].sort((a, b) => a - b);
      }
    } else {
      keepFreeUndo(
        freeEditing.blocks.length === 1
          ? `Changed ${shortDateLabel(freeEditing.blocks[0].date)} to ${timeLabel(from)}–${timeLabel(to)}.`
          : `Changed ${freeEditing.blocks.length} blocks to ${timeLabel(from)}–${timeLabel(to)}.`,
      );
      for (const block of freeEditing.blocks) {
        const old = slotsBetween(block.start, block.end);
        next[block.date] = [
          ...new Set([
            ...(next[block.date] || []).filter((s) => !old.includes(s)),
            ...withinOpen(block.date, slotsBetween(from, to)),
          ]),
        ].sort((a, b) => a - b);
      }
    }
    setSelection(next);
    setFreeEditing(null);
  };
  const removeFreeBlocks = () => {
    if (!freeEditing || freeEditing.all) return;
    keepFreeUndo(
      freeEditing.blocks.length === 1
        ? `Removed ${shortDateLabel(freeEditing.blocks[0].date)} ${timeLabel(freeEditing.blocks[0].start)}–${timeLabel(freeEditing.blocks[0].end)}.`
        : `Removed ${freeEditing.blocks.length} blocks.`,
    );
    const next: Availability = { ...availability };
    for (const block of freeEditing.blocks) {
      const old = slotsBetween(block.start, block.end);
      next[block.date] = (next[block.date] || []).filter((s) => !old.includes(s));
    }
    setSelection(next);
    setFreeEditing(null);
  };
  const removeFreeBlock = (date: string, slot: number) => {
    const slots = availability[date] || [];
    if (!slots.includes(slot)) return;
    const { first, last } = freeBlockAt(date, slot);
    keepFreeUndo(
      `Removed ${shortDateLabel(date)} ${timeLabel(first * SLOT_MINUTES)}–${timeLabel((last + 1) * SLOT_MINUTES)}.`,
    );
    setSelection({ ...availability, [date]: slots.filter((s) => s < first || s > last) });
    setFreeEditing(null);
  };
  const isEditingFree = useCallback(
    (date: string, slot: number) =>
      Boolean(
        freeEditing &&
        !freeEditing.all &&
        freeEditing.blocks.some(
          (b) => b.date === date && slot * SLOT_MINUTES >= b.start && slot * SLOT_MINUTES < b.end,
        ),
      ),
    [freeEditing],
  );
  const paintFree = useStableCallback((next: Availability) => {
    setFreeEditing(null);
    setSelection(next);
  });
  const stableSelectFreeBlock = useStableCallback(selectFreeBlock);
  const stableRemoveFreeBlock = useStableCallback(removeFreeBlock);
  const createEvent = async () => {
    if (!durationValid) {
      setCreateError("Check the session duration before creating your event.");
      return;
    }
    if (!title.trim()) {
      setCreateError("Give your event a title so your group knows what it is for.");
      return;
    }
    if (!dates.length) {
      setCreateError("Select at least one candidate date.");
      return;
    }
    if (datesLocked) {
      // Dates and open times are fixed; keep the responses and go back to sharing.
      setCreateError("");
      if (live && eventId && manageToken) {
        setCreating(true);
        try {
          await backend.updateEvent(eventId, manageToken, title.trim(), duration, dates, openTimes);
        } catch {
          setCreating(false);
          setCreateError("We couldn't save your changes. Check your connection and try again.");
          return;
        }
        setCreating(false);
      }
      navigate("share");
      return;
    }
    const short = datesTooShort(dates, duration, openTimes);
    if (short.length) {
      setCreateError(
        `These dates have no open time long enough for your ${duration}-minute session: ${short
          .map((d) => dateLabel(d, { weekday: "short", day: "numeric", month: "short" }))
          .join(", ")}.`,
      );
      return;
    }
    setCreateError("");
    setCreating(true);
    if (live) {
      try {
        if (eventId && manageToken) {
          await backend.updateEvent(eventId, manageToken, title.trim(), duration, dates, openTimes);
        } else {
          const made = await backend.createEvent(title.trim(), duration, dates, openTimes);
          backend.saveManage(made.id, made.manage_token);
          setEventId(made.id);
          setManageToken(made.manage_token);
          const url = new URL(window.location.href);
          url.searchParams.set("event", made.id);
          url.searchParams.set("manage", made.manage_token);
          window.history.replaceState(null, "", url);
        }
      } catch {
        setCreating(false);
        setCreateError("We couldn't create your event. Check your connection and try again.");
        return;
      }
    } else {
      await new Promise((resolve) => setTimeout(resolve, FAKE_NETWORK_MS));
    }
    setCreated(true);
    setCreating(false);
    setResponses(live ? [] : exampleResponses(dates).slice(0, 2));
    setSnapshot(null);
    setAvailability({});
    setSaveState("idle");
    navigate("share");
  };
  const shareLink = (kind: "invitation" | "organiser") => {
    const url = new URL(window.location.href);
    if (live && eventId) {
      url.search =
        kind === "invitation"
          ? `?view=availability&event=${eventId}`
          : `?view=results&event=${eventId}&manage=${manageToken}`;
      return url.href;
    }
    url.search =
      kind === "invitation"
        ? "?view=availability&event=study-session"
        : "?view=results&manage=private-demo";
    return url.href;
  };
  const copyLink = async (kind: "invitation" | "organiser") => {
    const href = shareLink(kind);
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(href);
      else {
        const field = document.createElement("textarea");
        field.value = href;
        document.body.appendChild(field);
        field.select();
        const success = document.execCommand("copy");
        field.remove();
        if (!success) throw new Error("Copy unavailable");
      }
      setCopied(kind);
      setCopyError("");
      window.setTimeout(() => setCopied(""), 3500);
    } catch {
      setCopyError(
        "Your browser could not copy the link. Select the link above and copy it manually.",
      );
    }
  };
  const useExample = () => {
    const example = exampleResponses(dates)[2];
    setName(example.name);
    setAvailability(example.availability);
    setSaveState("editing");
    setSaveError("");
  };
  const submitAvailability = async () => {
    if (!name.trim()) {
      setSaveError("Enter a display name before submitting.");
      document.getElementById("display-name")?.focus();
      return;
    }
    if (!selectedSlots) {
      setSaveError(
        "Select at least one available time: drag in the grid, or use “Same hours on all dates”.",
      );
      return;
    }
    setSaveState("saving");
    setSaveError("");
    if (live && eventId) {
      const clean = Object.fromEntries(
        dates.map((date) => [
          date,
          (availability[date] || []).filter((slot) => openTimes[date].includes(slot)),
        ]),
      );
      try {
        const saved = await backend.submitResponse(
          eventId,
          name.trim(),
          clean,
          backend.loadMine(eventId),
        );
        backend.saveMine(eventId, saved);
      } catch {
        setSaveState("error");
        setSaveError(
          "We couldn't save your availability. Your selections are safe. Please try again.",
        );
        return;
      }
      setSubmitted(clean);
      setResponseCount((n) => Math.max(n, 1));
      setSnapshot(null);
      setSaveState("saved");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, FAKE_NETWORK_MS));
    if (failSave) {
      setFailSave(false);
      setSaveState("error");
      setSaveError(
        "We couldn't save your availability. Your selections are safe. Please try again.",
      );
      return;
    }
    const cleanAvailability = Object.fromEntries(
      dates.map((date) => [
        date,
        (availability[date] || []).filter((slot) => openTimes[date].includes(slot)),
      ]),
    );
    setResponses((current) => [
      ...current.filter((r) => r.id !== "you"),
      { id: "you", name: name.trim(), availability: cleanAvailability },
    ]);
    setSubmitted(cleanAvailability);
    setSaveState("saved");
  };
  const requestResults = async () => {
    if (!durationValid) {
      document.getElementById("results-duration")?.focus();
      return;
    }
    setLoadingResults(true);
    setResultsError(false);
    if (live) {
      try {
        if (!eventId || !manageToken) throw new Error("No organiser link");
        const all = await backend.getResults(eventId, manageToken);
        setResponses(all);
        setResponseCount(all.length);
        setSnapshot(all);
        setUpdatedAt(clockNow());
      } catch {
        setResultsError(true);
      }
      setLoadingResults(false);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, FAKE_NETWORK_MS));
    setLoadingResults(false);
    if (failResults) {
      setFailResults(false);
      setResultsError(true);
      return;
    }
    setSnapshot(structuredClone(responses));
    setUpdatedAt(
      new Date().toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Amsterdam",
      }),
    );
  };
  // Live: load the event from the link, the participant's own answer (kept in this browser)
  // and, with the organiser link, everyone's answers.
  useEffect(() => {
    if (!live || !eventId) return;
    let cancelled = false;
    (async () => {
      try {
        const event = await backend.getEvent(eventId);
        if (cancelled) return;
        if (!event) {
          setEventError(
            "This event link doesn't exist or was deleted. Check the link with your organiser.",
          );
          return;
        }
        setTitle(event.title);
        setDates([...event.dates].sort());
        setOpenOverrides(event.open_times);
        setDuration(event.duration);
        setDurationControlKey((k) => k + 1);
        setResponseCount(event.response_count);
        setCreated(true);
        const mine = backend.loadMine(eventId);
        if (mine) {
          const answer = await backend.getMyResponse(mine.id, mine.edit_token);
          if (answer && !cancelled) {
            setName(answer.name);
            setAvailability(answer.availability);
            setSubmitted(answer.availability);
            setSaveState("saved");
          }
        }
        if (manageToken) {
          backend.saveManage(eventId, manageToken);
          const all = await backend.getResults(eventId, manageToken);
          if (!cancelled) {
            setResponses(all);
            setSnapshot(all);
            setUpdatedAt(clockNow());
          }
        }
      } catch {
        if (!cancelled)
          setEventError("We couldn't load this event. Check your connection and reload.");
      } finally {
        if (!cancelled) setEventLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Open Results with the answer already there: fetch responses once on arrival.
  useEffect(() => {
    if (
      view === "results" &&
      !snapshot &&
      !loadingResults &&
      !resultsError &&
      (live ? Boolean(eventId && manageToken) : responses.length)
    ) {
      void requestResults();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
  const loadRecovery = () => {
    const data = exampleResponses(dates);
    setResponses(data);
    setSnapshot(structuredClone(data));
    setDuration(90);
    setDurationControlKey((key) => key + 1);
    setDurationValid(true);
    setUpdatedAt("14:32");
    setResultsError(false);
    setCreated(true);
    setDemoOpen(false);
    setIndividualOpen(false);
    navigate("results");
  };
  const pageTitles: Record<View, string> = {
    create: "Create a study event",
    share: "Share your event",
    availability: "Your availability",
    results: "Group results",
  };
  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="header-inner">
          <a
            href="?view=create"
            className="brand"
            onClick={(e) => {
              // A participant leaves the event they were invited to and starts a fresh page.
              if (participantOnly) return;
              e.preventDefault();
              navigate("create");
            }}
          >
            <span className="logo" aria-label="sTUDi">
              <span aria-hidden="true">s</span>
              <span className="logo-tud" aria-hidden="true">
                TUD
              </span>
              <span aria-hidden="true">i</span>
              <span className="logo-caret" aria-hidden="true" />
            </span>
          </a>
        </div>
      </header>
      <main className={`planner-box view-${view}`}>
        {eventLoading || eventError ? (
          <div className="event-status" role={eventError ? "alert" : "status"}>
            {eventError ? (
              <>
                <h1>Event not available</h1>
                <p>{eventError}</p>
              </>
            ) : (
              <p>
                <span className="spinner" /> Loading event…
              </p>
            )}
          </div>
        ) : (
          <>
            {!isParticipant && (
              <nav className="step-nav" aria-label="Planning steps">
                {ORGANISER_STEPS.map((item, i) => (
                  <button
                    key={item.id}
                    className={`step-item ${view === item.id ? "active" : ""} ${created && i < currentStep ? "done" : ""}`}
                    onClick={() => navigate(item.id)}
                    aria-current={view === item.id ? "step" : undefined}
                  >
                    <span className="step-number">{String(i + 1).padStart(2, "0")}</span>
                    {item.label}
                  </button>
                ))}
              </nav>
            )}
            {view === "availability" && ownTimes && (
              <Button
                variant="text"
                className="back-link"
                onClick={() => {
                  setOwnTimes(false);
                  navigate("share");
                }}
              >
                <Icon name="arrow" size={16} className="icon-flip" />
                Back to Share link
              </Button>
            )}
            <div className="page-heading">
              <div>
                <h1>{pageTitles[view]}</h1>
              </div>
            </div>

            {view === "create" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void createEvent();
                }}
              >
                <div className="create-form">
                  <div className="event-fields">
                    <div>
                      <label className="field-label" htmlFor="event-title">
                        Event title
                      </label>
                      <input
                        id="event-title"
                        className="text-input"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        maxLength={100}
                        placeholder="e.g. Microeconomics study session"
                      />
                    </div>
                    <div className="duration-field create-duration">
                      <label className="field-label" htmlFor="duration">
                        Session duration
                      </label>
                      <DurationStepper
                        key={`create-${durationControlKey}`}
                        value={duration}
                        onChange={setDuration}
                        onValidityChange={setDurationValid}
                      />
                    </div>
                    <div className="timezone-field">
                      <span className="field-label">Time zone</span>
                      <p className="timezone-note">Europe/Amsterdam</p>
                    </div>
                  </div>
                  <section className="dates-field">
                    <div className="dates-heading">
                      <h2>Candidate dates and times</h2>
                      <p className="group-hours-note">
                        <Icon name="info" size={15} />
                        Sets the hours your group can mark, not your own free times.
                      </p>
                    </div>
                    {datesLocked ? (
                      <div className="locked-note" role="status">
                        <Icon name="lock" size={16} />
                        <p>
                          <strong>
                            Dates and times are locked: {responses.length}{" "}
                            {responses.length === 1 ? "person has" : "people have"} answered.
                          </strong>{" "}
                          Changing them would make those answers wrong. You can still change the
                          title and the session duration.
                        </p>
                        <button type="button" className="inline-link" onClick={startNewEvent}>
                          Start a new event instead
                        </button>
                      </div>
                    ) : (
                      <p className="field-note">
                        Click or drag to pick dates, then set each date's hours in the grid.
                      </p>
                    )}
                    <div className="dates-layout">
                      <MonthPicker
                        dates={dates}
                        editing={editingDates}
                        onChange={pickDates}
                        locked={datesLocked}
                      />
                      <div className="open-times">
                        {!datesLocked && (
                          <HoursBar
                            label="Hours for the selected blocks"
                            editing={editing}
                            onEdit={setEditing}
                            onApply={applyHours}
                            onRemove={removeSelectedBlocks}
                            allTitle="Hours for all dates"
                            allNote="Replaces the times of every date. New dates get these hours too."
                            allApply="Apply to all dates"
                            undo={undo}
                            onUndo={restoreUndo}
                            idleAction={
                              <Button
                                variant="secondary"
                                disabled={!dates.length}
                                onClick={() =>
                                  setEditing({ all: true, blocks: [], from: start, to: end })
                                }
                              >
                                Set hours for all dates
                              </Button>
                            }
                          />
                        )}
                        {dates.length && datesLocked ? (
                          <AvailabilityCalendar
                            dates={grid.dates}
                            start={0}
                            end={1440}
                            scrollTo={windowStart}
                            value={grid.openTimes}
                            onChange={paintFromGrid}
                            readOnly
                            labels={LOCKED_TIMES_LABELS}
                          />
                        ) : dates.length ? (
                          <AvailabilityCalendar
                            dates={grid.dates}
                            start={0}
                            end={1440}
                            scrollTo={windowStart}
                            value={grid.openTimes}
                            onChange={paintFromGrid}
                            onBlockClick={stableSelectBlock}
                            isEditing={isEditingCell}
                            onBlockDoubleClick={stableRemoveOpenBlock}
                            onRemoveDate={stableRemoveDate}
                            dateNote={dateNote}
                            labels={OPEN_TIMES_LABELS}
                          />
                        ) : (
                          <p className="field-note">Pick at least one date to set its times.</p>
                        )}
                      </div>
                    </div>
                  </section>
                </div>
                {createError && (
                  <div className="error-message" role="alert">
                    <Icon name="alert" size={18} />
                    {createError}
                  </div>
                )}
                <div className="action-footer">
                  <span />
                  <Button type="submit" disabled={creating}>
                    {creating ? (
                      <>
                        <span className="spinner" />
                        Creating event…
                      </>
                    ) : (
                      <>
                        {datesLocked ? "Save changes" : "Create event"}
                        <Icon name="arrow" size={19} />
                      </>
                    )}
                  </Button>
                </div>
              </form>
            )}

            {view === "share" && (
              <div className="share-view">
                <EventSummary title={title} dates={dates} duration={duration} />
                <section className="share-card">
                  <label className="field-label" htmlFor="invitation-link">
                    Participant invitation link
                  </label>
                  <p className="field-note">Anyone with this link can submit availability.</p>
                  <div className="link-row">
                    <div className="link-field">
                      <input
                        id="invitation-link"
                        readOnly
                        value={shareLink("invitation")}
                        onFocus={(e) => e.target.select()}
                      />
                    </div>
                    <Button onClick={() => void copyLink("invitation")}>
                      <Icon name={copied === "invitation" ? "check" : "copy"} size={18} />
                      {copied === "invitation" ? "Link copied" : "Copy invitation link"}
                    </Button>
                  </div>
                  {copied === "invitation" && (
                    <p className="copy-feedback" role="status">
                      <Icon name="check" size={16} />
                      Invitation link copied
                    </p>
                  )}
                </section>
                <section className="share-card private-card">
                  <label className="field-label" htmlFor="organiser-link">
                    Organiser-management link{" "}
                    <span className="private-badge">
                      <Icon name="lock" size={13} />
                      Private
                    </span>
                  </label>
                  <p className="field-note">
                    Only for you. Keep this link private to manage results.
                  </p>
                  <div className="link-row">
                    <div className="link-field">
                      <Icon name="lock" size={19} />
                      <input
                        id="organiser-link"
                        readOnly
                        value={shareLink("organiser")}
                        onFocus={(e) => e.target.select()}
                      />
                    </div>
                    <div className="link-actions">
                      <Button variant="secondary" onClick={() => void copyLink("organiser")}>
                        <Icon name={copied === "organiser" ? "check" : "copy"} size={18} />
                        {copied === "organiser" ? "Link copied" : "Copy organiser link"}
                      </Button>
                      <a
                        className="btn btn-secondary"
                        href={shareLink("organiser")}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Open organiser link (opens in a new tab)"
                      >
                        <Icon name="external" size={18} />
                        Open organiser link
                      </a>
                    </div>
                  </div>
                  {copied === "organiser" && (
                    <p className="copy-feedback" role="status">
                      <Icon name="check" size={16} />
                      Organiser link copied
                    </p>
                  )}
                </section>
                {copyError && (
                  <div className="error-message" role="alert">
                    <Icon name="alert" size={18} />
                    {copyError}
                  </div>
                )}
                <div className="action-footer">
                  {!live && <span className="demo-note">Demo links do not store or protect data.</span>}
                  <div className="footer-actions">
                    <Button
                      variant="text"
                      onClick={() => {
                        setOwnTimes(true);
                        navigate("availability");
                      }}
                    >
                      Add my own times
                    </Button>
                    <Button variant="secondary" onClick={() => navigate("results")}>
                      Go to results
                      <Icon name="arrow" size={18} />
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {view === "availability" && saveState === "saved" && (
              <section className="sent-card" role="status" aria-live="polite">
                <span className="sent-icon" aria-hidden="true">
                  <Icon name="check" size={26} />
                </span>
                <h2>Thanks, {name.trim().split(/\s+/)[0]}. Your times are in.</h2>
                <p className="sent-lead">
                  The organiser sees when everyone is free and picks a time for{" "}
                  <strong>{title}</strong>.
                </p>
                <div className="sent-summary">
                  <div className="sent-summary-head">
                    <span>You marked</span>
                    <strong>{formatHours(submittedSlots)}</strong>
                    <span>
                      on {submittedRanges.length} {submittedRanges.length === 1 ? "date" : "dates"}
                    </span>
                  </div>
                  <dl className="sent-times">
                    {submittedRanges.map(({ date, ranges }) => (
                      <div key={date}>
                        <dt>
                          {dateLabel(date, { weekday: "short", day: "numeric", month: "short" })}
                        </dt>
                        <dd>
                          {ranges
                            .map((range) => `${timeLabel(range.start)}–${timeLabel(range.end)}`)
                            .join(", ")}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <p className="sent-note">
                  Times in Europe/Amsterdam. Open the same link again to change them.
                </p>
                <div className="sent-actions">
                  <Button variant="secondary" onClick={() => setSaveState("editing")}>
                    Change my times
                  </Button>
                  {!participantOnly && (
                    <Button variant="text" onClick={() => navigate("results")}>
                      View organiser results
                      <Icon name="arrow" size={18} />
                    </Button>
                  )}
                </div>
              </section>
            )}

            {view === "availability" && saveState !== "saved" && (
              <div className="availability-view">
                <div className="availability-top">
                  <EventSummary title={title} dates={dates} duration={duration} />
                  <div className="name-field">
                    <label className="field-label" htmlFor="display-name">
                      Display name
                    </label>
                    <input
                      className="text-input"
                      id="display-name"
                      placeholder="e.g. Alex Morgan"
                      value={name}
                      maxLength={50}
                      disabled={saveState === "saving"}
                      onChange={(e) => {
                        setName(e.target.value);
                        setSaveState("editing");
                        setSaveError("");
                      }}
                    />
                  </div>
                </div>
                <p className="availability-instructions">Click or drag to mark when you're free.</p>
                <HoursBar
                  label="Hours for your selected blocks"
                  editing={freeEditing}
                  onEdit={setFreeEditing}
                  onApply={applyFreeHours}
                  onRemove={removeFreeBlocks}
                  allTitle="Mark the same hours on every date"
                  allNote="Adds these hours to every date, inside the organiser's times. Your other times stay."
                  allApply="Mark on all dates"
                  undo={freeUndo}
                  onUndo={restoreFreeUndo}
                  idleAction={
                    <Button
                      variant="secondary"
                      disabled={!dates.length || saveState === "saving"}
                      onClick={() =>
                        setFreeEditing({
                          all: true,
                          blocks: [],
                          from: gridStart,
                          to: Math.min(gridEnd, gridStart + 120),
                        })
                      }
                    >
                      Same hours on all dates
                    </Button>
                  }
                />
                <AvailabilityCalendar
                  dates={dates}
                  start={gridStart}
                  end={gridEnd}
                  open={openTimes}
                  value={availability}
                  onChange={paintFree}
                  onBlockClick={stableSelectFreeBlock}
                  isEditing={isEditingFree}
                  onBlockDoubleClick={stableRemoveFreeBlock}
                  disabled={saveState === "saving"}
                />
                {saveError && (
                  <div className="error-message" role="alert">
                    <Icon name="alert" size={18} />
                    {saveError}
                  </div>
                )}
                <div className="action-footer availability-footer">
                  <div className="selection-summary">
                    <strong>
                      {selectedSlots ? `${selectedSlots / 4} hours selected` : "No times selected"}
                    </strong>
                    <span>
                      {saveState === "editing" ? (
                        "Unsaved changes"
                      ) : saveState === "error" ? (
                        "Not saved"
                      ) : saveState === "saving" ? (
                        "Saving…"
                      ) : demoMode ? (
                        <button className="inline-link" onClick={useExample}>
                          Try example availability
                        </button>
                      ) : null}
                    </span>
                  </div>
                  <Button
                    onClick={() => void submitAvailability()}
                    disabled={saveState === "saving"}
                  >
                    {saveState === "saving" ? (
                      <>
                        <span className="spinner" />
                        Saving availability…
                      </>
                    ) : (
                      <>
                        {saveState === "error" ? "Try submitting again" : "Submit availability"}
                        <Icon name="arrow" size={18} />
                      </>
                    )}
                  </Button>
                </div>
              </div>
            )}

            {view === "results" && (
              <div className="results-view">
                <EventSummary title={title} dates={dates} duration={duration} />
                <div className="results-layout">
                  <div className="results-main">
                    {(snapshot || loadingResults) && !resultsError && (
                      <section className="nearest-panel" aria-label="Nearest time everyone is free">
                        <div className="nearest-heading">
                          <div>
                            <p className="nearest-kicker">Nearest time everyone is free</p>
                          </div>
                        </div>
                        {loadingResults && (
                          <p className="nearest-loading" role="status">
                            <span className="spinner" />
                            Finding the earliest time…
                          </p>
                        )}
                        {snapshot && !loadingResults && (
                          <div className="nearest-result" role="status">
                            {nearest ? (
                              <>
                                <strong className="nearest-time">
                                  {dateLabel(nearest.date, {
                                    weekday: "long",
                                    day: "numeric",
                                    month: "long",
                                  })}
                                  , {timeLabel(nearest.start)}–{timeLabel(nearest.end)}
                                </strong>
                                {nearestMinutes < duration && (
                                  <Button
                                    variant="text"
                                    onClick={() => {
                                      setDuration(nearestMinutes);
                                      setDurationValid(true);
                                      setDurationControlKey((key) => key + 1);
                                    }}
                                  >
                                    Use {nearestMinutes} minutes instead
                                  </Button>
                                )}
                              </>
                            ) : (
                              <>
                                <strong className="nearest-time">None</strong>
                                <p>
                                  {snapshot.length
                                    ? `There is no time when all ${snapshot.length} respondents are free.`
                                    : "No submitted responses yet."}
                                </p>
                              </>
                            )}
                          </div>
                        )}
                      </section>
                    )}
                    <section className="results-paper">
                      <div className="results-paper-heading">
                        <h2>Shared study times</h2>
                        <Button
                          onClick={() => void requestResults()}
                          disabled={loadingResults || !responses.length}
                        >
                          {loadingResults ? (
                            <>
                              <span className="spinner" />
                              Finding times…
                            </>
                          ) : (
                            <>
                              <Icon name={snapshot ? "refresh" : "chart"} size={21} />
                              {snapshot ? "Update results" : "View results"}
                            </>
                          )}
                        </Button>
                      </div>
                      {resultsError && (
                        <div className="error-message" role="alert">
                          <Icon name="alert" size={19} />
                          <span>
                            Couldn’t retrieve responses.{" "}
                            {snapshot
                              ? "Your previous results are unchanged."
                              : "Please try again."}
                          </span>
                        </div>
                      )}
                      {loadingResults ? (
                        <div className="results-empty" role="status">
                          <div className="loading-ring" />
                          <h3>Finding a time for everyone…</h3>
                          <p>Checking every response, for the whole session.</p>
                        </div>
                      ) : !snapshot ? (
                        <div className="results-empty">
                          <h3>{responses.length ? "Results not loaded" : "No responses yet"}</h3>
                          <p>
                            {responses.length
                              ? "Click “View results” to find times that fit everyone."
                              : "Share the invitation link with your group."}
                          </p>
                          {!responses.length && (
                            <Button variant="secondary" onClick={() => navigate("share")}>
                              Share invitation
                            </Button>
                          )}
                        </div>
                      ) : !snapshot.length ? (
                        <div className="results-empty">
                          <h3>No submitted responses</h3>
                          <p>Share your invitation, then update results.</p>
                        </div>
                      ) : !matches.length ? (
                        <div className="no-match-state">
                          <h3>No shared {duration}-minute time</h3>
                          <p>
                            No interval fits all <strong>{snapshot.length} respondents</strong>.
                          </p>
                          <span>
                            Try a shorter duration, or explore individual availability below.
                          </span>
                        </div>
                      ) : (
                        <div className="match-results">
                          <div className="match-success">
                            <div>
                              <h3>
                                {matches.length}{" "}
                                {matches.length === 1 ? "time works" : "times work"} for everyone
                              </h3>
                            </div>
                          </div>
                          {[...new Set(matches.map((m) => m.date))].map((date) => (
                            <section className="date-result" key={date}>
                              <h3>
                                {dateLabel(date, {
                                  weekday: "long",
                                  day: "numeric",
                                  month: "long",
                                })}
                              </h3>
                              <div className="date-options">
                                {matches
                                  .filter((m) => m.date === date)
                                  .map((match) => (
                                    <div className="match-slot" key={match.start}>
                                      <div>
                                        <span className="match-time">
                                          <strong>
                                            {timeLabel(match.start)} <span>–</span>{" "}
                                            {timeLabel(match.end)}
                                          </strong>
                                        </span>
                                        <span className="match-duration">{duration} minutes</span>
                                      </div>
                                      <span className="everyone-label">
                                        <Icon name="check" size={17} />
                                        {snapshot.length === 1
                                          ? "Available"
                                          : `All ${snapshot.length} available`}
                                      </span>
                                    </div>
                                  ))}
                              </div>
                            </section>
                          ))}
                        </div>
                      )}
                      {snapshot && !loadingResults && (
                        <p className="results-caption">
                          <Icon name="check" size={16} />
                          Based on {snapshot.length} submitted{" "}
                          {snapshot.length === 1 ? "response" : "responses"} · Updated at{" "}
                          {updatedAt}
                          <span>Europe/Amsterdam</span>
                        </p>
                      )}
                      {responsesChanged && (
                        <div className="refresh-notice">
                          <Icon name="refresh" size={18} />
                          Responses changed. Click “Update results” to refresh.
                        </div>
                      )}
                    </section>
                    <section className="individual-panel">
                      <button
                        className="individual-toggle"
                        aria-label="View individual availability"
                        onClick={() => setIndividualOpen(!individualOpen)}
                        aria-expanded={individualOpen}
                      >
                        <span>
                          View individual availability
                          <span className="read-only-label">Read-only</span>
                        </span>
                        <Icon
                          name="chevron"
                          size={20}
                          className={individualOpen ? "rotate-180" : ""}
                        />
                      </button>
                      {individualOpen && (
                        <div className="individual-content">
                          {displayedResponses.length ? (
                            <div className="individual-list">
                              {displayedResponses.map((person) => {
                                const grouped = availabilityRanges(
                                  person.availability,
                                  dates,
                                  windowStart,
                                  windowEnd,
                                  openTimes,
                                );
                                return (
                                  <section className="individual-person" key={person.id}>
                                    <h3>{person.name}</h3>
                                    {grouped.length ? (
                                      <dl>
                                        {grouped.map(({ date, ranges }) => (
                                          <div key={date}>
                                            <dt>
                                              {dateLabel(date, {
                                                weekday: "short",
                                                day: "numeric",
                                                month: "short",
                                              })}
                                            </dt>
                                            <dd>
                                              {ranges
                                                .map(
                                                  (range) =>
                                                    `${timeLabel(range.start)}–${timeLabel(range.end)}`,
                                                )
                                                .join(", ")}
                                            </dd>
                                          </div>
                                        ))}
                                      </dl>
                                    ) : (
                                      <p>No availability</p>
                                    )}
                                  </section>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="field-note">No submitted availability yet.</p>
                          )}
                        </div>
                      )}
                    </section>
                  </div>
                  <aside className="results-sidebar">
                    <section className="duration-card">
                      <label className="field-label" htmlFor="results-duration">
                        Session duration
                      </label>
                      <DurationStepper
                        key={`results-${durationControlKey}`}
                        value={duration}
                        onChange={setDuration}
                        onValidityChange={setDurationValid}
                        id="results-duration"
                      />
                      <p className="recalculate-note">
                        Changing duration recalculates the responses shown here.
                      </p>
                    </section>
                    <section className="response-line">
                      <div className="responses-heading">
                        <h2>Submitted responses</h2>
                        <span className="response-count">{displayedResponses.length}</span>
                      </div>
                      <div className="respondent-list">
                        {displayedResponses.length ? (
                          displayedResponses.map((person) => (
                            <div className="respondent" key={person.id}>
                              <div>
                                <strong>{person.name}</strong>
                                <span>
                                  <Icon name="check" size={14} />
                                  Availability submitted
                                </span>
                              </div>
                            </div>
                          ))
                        ) : (
                          <p className="field-note">No responses yet</p>
                        )}
                      </div>
                      <p className="responses-note">
                        <Icon name="info" size={17} />
                        <span>
                          New responses are retrieved only when you click “
                          {snapshot ? "Update" : "View"} results”.
                        </span>
                      </p>
                    </section>
                  </aside>
                </div>
              </div>
            )}
          </>
        )}
      </main>
      {demoMode && (
        <div className="prototype-tools">
          <span className="prototype-disclaimer">
            Interactive prototype · Changes stay in this session
          </span>
          <button
            className="demo-toggle"
            disabled={busy}
            onClick={() => setDemoOpen(!demoOpen)}
            aria-expanded={demoOpen}
          >
            Prototype examples
            <Icon name="chevron" size={15} />
          </button>
          {demoOpen && !busy && (
            <div className="demo-popover">
              <button onClick={loadRecovery}>90 → 60 min recovery example</button>
              <button
                onClick={() => {
                  setAvailability({});
                  setName("");
                  setSaveState("idle");
                  setSaveError("");
                  setDemoOpen(false);
                  navigate("availability");
                }}
              >
                Empty availability
              </button>
              <button
                onClick={() => {
                  useExample();
                  setFailSave(true);
                  setDemoOpen(false);
                  navigate("availability");
                }}
              >
                Try a save error
              </button>
              <button
                onClick={() => {
                  setResponses([]);
                  setSnapshot(null);
                  setResultsError(false);
                  setDemoOpen(false);
                  navigate("results");
                }}
              >
                No submitted responses
              </button>
              <button
                onClick={() => {
                  setFailResults(true);
                  setDemoOpen(false);
                  navigate("results");
                }}
              >
                Try a results error
              </button>
              <p>Synthetic data · Session-only changes</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
