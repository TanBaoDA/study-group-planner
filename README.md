# sTUDi (Study Group Planner)

> **TU Delft student project** for the course CSE12B *Human Computer Interaction & AI-Assisted Prototyping* (HAIP), 2026-27, Group 36. Made by students for coursework; not an official TU Delft product.

A clickable web prototype that helps first-year international students find a study time that works for the whole group. An organiser creates an event, shares a link, everyone marks when they are free, and the app shows the times that fit **everyone**.

The code was generated and iterated in **Figma Make** (file `testHAIP`) and exported here.

![Availability grid](docs/screenshots/3-availability.png)

## Quick start

Requirements: Node.js 20+ (22 recommended) and pnpm (or npm).

```bash
git clone https://github.com/TanBaoDA/study-group-planner.git
cd study-group-planner
pnpm install        # or: npm install
pnpm dev            # open the URL Vite prints, e.g. http://localhost:5173
```

Other scripts:

| Command | What it does |
| --- | --- |
| `pnpm build` | Production build into `dist/` (static files, can be hosted on Vercel/Netlify) |
| `pnpm preview` | Serve the production build locally |
| `pnpm test` | Run the 11 unit tests for the matching logic (`src/planner.test.mjs`) |
| `pnpm typecheck` | TypeScript check |

Open a specific screen directly with `?view=create`, `?view=share`, `?view=availability` or `?view=results`; add `&demo=1` for the prototype helpers (hidden otherwise, and never in shared links).

## What the prototype does

1. **Create event**: title, session duration and time zone on top; candidate dates and their open times below. The calendar is one scroll box of 12 months (weekday row and month name stay at the top): click a day to toggle it, or drag to pick the rectangle of days between the start and current day, also into the next months (drag to the box's edge and it scrolls by itself; starting on a picked day clears). A note says the grid sets the hours the group can mark, not the organiser's own free times. Next to the calendar, a grid shows the open times of every date (08:00–22:00 to start): drag to open or close times (same as the availability grid), and double-click an open block to remove just that block. A date can have several open blocks. Click an open block to type its times in the hours bar above the grid (From/To with −/+ in 15-minute steps, typed times rounded to the nearest quarter-hour); click more blocks to change them together with one Apply. **Set hours for all dates** replaces every date's times, and new dates get these hours. The × on a date's heading removes that date. Every change in the grid can be undone from the bar for 8 seconds. The 12-month calendar, the note, multi-block editing, "Set hours for all dates" and the × come from Khoi's "Bold campus" version. Open times are light green bars. **After the first response, dates and open times are locked** (as promised in D1): the calendar and grid become read-only with a note saying how many people answered, the button becomes "Save changes", and only the title and session duration can change. "Start a new event instead" clears the responses and unlocks it. In Availability, times outside a date's open times are hatched grey and can't be selected; matching only uses open times (`open` argument in `src/planner.ts`).
2. **Share link**: participant link and private organiser link (demo links, nothing is stored). The organiser link has "Copy" and "Open" (new tab) buttons. "Add my own times" opens Availability for the organiser (optional), with "Back to Share link" above the title so the organiser can still copy the link; "Go to results" is the next step.
3. **Availability** (participant page, no step bar): participant enters a display name and marks free 15-minute blocks.
   - Click a cell to toggle it.
   - **Drag in any direction, including diagonally**: the rectangle between the start cell and the current cell (across dates and times) is selected, like when2meet. Starting a drag on a selected cell erases the rectangle instead. Works with mouse, touch and pen.
   - **Type exact hours**, the same hours bar as in Create: click a marked block to type its From/To (15-minute steps), click more blocks to change them together, and double-click a block to remove it. **Same hours on all dates** adds one time range to every date, clipped to the organiser's open times; your other times stay. Every change can be undone from the bar for 8 seconds. The month calendar, the × on dates and the "replace all" of Create are left out on purpose: participants don't change the organiser's dates or open times.
   - With many dates, the grid scrolls sideways (trackpad, Shift + wheel, or the arrows above it); the time column and date headings stay in place, and dragging to the grid's edge scrolls by itself. The Create grid works the same way.
   - After **Submit availability**, a confirmation page shows a short summary of what was sent (total time and the times per date) with "Change my times".
4. **Results**: computes every interval of the chosen duration where all respondents are free; the best match is highlighted. Opening Results fetches the responses automatically, and the top card shows the **nearest time everyone is free**, the earliest moment when everyone is free (e.g. "Tuesday 22 September, 14:00–15:00"), with a one-click "Use 60 minutes instead" when it is shorter than the session, or "None" when there is no shared time (`findEarliestSharedTime` in `src/planner.ts`). "View individual availability" lists each person's free times **as text** per date (e.g. `Mon 21 Sept 10:00–11:00`), no per-person grid.

Add `demo=1` to the URL (for example `?view=results&demo=1`) for prototype helpers: "Try example availability" and the "Prototype examples" menu (bottom right), which loads demo scenarios (no responses yet, no shared time, etc.) for usability tests.

**Storage:** with Supabase keys set (see below), events and answers are saved and shared between browsers: the organiser gets a participant link (`?view=availability&event=<id>`) and a private organiser link (`…&manage=<token>`); a participant's own answer is remembered in their browser so they can change it later; dates and open times are locked on the server after the first answer. Without keys, or with `demo=1`, the app runs as the in-memory prototype with example people. A real event starts blank (no title, no dates picked; the calendar opens at the current month); the prototype keeps its example event. No accounts in either mode.

## Shared storage (Supabase) and deployment (Vercel)

1. Create a Supabase project (Free, region Central EU / Frankfurt).
2. In Supabase → SQL Editor, paste all of [`supabase/schema.sql`](supabase/schema.sql) and click Run. It creates the `events` and `responses` tables (closed to the browser by row level security) and the functions the app calls (`create_event`, `get_event`, `update_event`, `submit_response`, `get_my_response`, `get_results`, `delete_event`). Links carry random tokens; only the organiser link can read everyone's answers.
3. Set two environment variables (Supabase → Project Settings → API): `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (the public anon / publishable key, never the service role key). Locally: put them in `.env.local` (ignored by git). On Vercel: Project → Settings → Environment Variables, then redeploy.
4. Vercel project `studi` deploys `main` automatically (Vite preset, build `vite build`, output `dist`); every pull request gets a preview link.

## Design rules (keep these when you change the UI)

- **Cream & green palette.** Use only the colour tokens at the top of `src/index.css` (`--ink`, `--muted`, `--accent`, `--accent-soft`, `--free`, …), never hard-coded hex values in components. Light cream page (`--canvas` `#f7f5ee`), off-white surfaces for inputs, calendar, grids and cards (`--surface` `#fdfcf8`), near-black text, one deep green (`--accent` `#1f4a36`) for buttons, picked days, the active step and the left edge of time bars, apricot (`--peach`) only for warnings. No shadows, gradients or illustrations (a hatch pattern marks closed or editing cells).
- One meaning per colour: **light green bar** = hours the organiser opened (Create), **green bar with a dark-green left edge** = time someone marked free (Availability), **hatched grey** = outside the organiser's hours.
- Organiser pages show a 3-step bar (Create event → Share link → Results); the participant's Availability page shows no step bar.
- App name and logo: **sTUDi** (lowercase s and i around TUD in `--accent`, with a blinking terminal caret that stops for reduced motion). No placeholder images next to the logo or names.
- Coder look with two monospace fonts, both open source (OFL) and bundled with `@fontsource`: **JetBrains Mono** (bold) for the logo and page titles, **Cascadia Code** for section titles and everything else. Page titles 32–48 px, text 14 / 16 px.
- Organiser steps are plain tabs (`01 Create event`, `02 Share link`, `03 Results`); only the current one is underlined.
- Few lines: no row lines inside time bars, faint row lines elsewhere, no tinted bands inside the calendar or grids.
- Near-square corners: one `--radius` (2 px) for every box, button, chip and step number. Buttons 40 px high. Primary = `--accent` fill + light text, secondary = paper + border, tertiary = underlined text.
- Layout keeps working with browser zoom (Ctrl + / Ctrl −) from 67 % to 200 %: no sideways page scroll; wide grids scroll inside their own box.
- Spacing on an 8 px grid. No frame around the page or around whole sections: content sits on the page ground. Frames only mark separate objects: the calendar, the time grids, inputs, the two link cards on Share and the Results cards. The event line (title, dates, duration, time zone) is plain text. Tinted boxes mark the hours bar, warnings (private link) and the nearest-time card.
- Create's top row has three aligned fields: Event title, Session duration and Time zone.
- Text is short: instructions and warnings only, no slogans or encouragement lines.
- Time unit is **15 minutes** everywhere (`SLOT_MINUTES` in `src/planner.ts`): durations 15–1440 min in 15-min steps, survey window in 15-min steps, one grid row per 15 min.
- Accessibility: text contrast at least 4.5:1 and control borders at least 3:1 (ratios are noted next to each token), visible green focus outline, all controls reachable by keyboard, never colour alone (hatching, labels, check marks).

## Project structure

```
index.html                 HTML shell
src/main.tsx               React entry point
src/App.tsx                All screens: create, share, availability (grid + drag), results
src/components/
  PlannerControls.tsx      Duration stepper and 24h clock time fields
  Icons.tsx                Inline line icons
src/planner.ts             Pure logic: slots, matching (findMatches), ranges, validation
src/planner.test.mjs       Node unit tests for planner.ts
src/index.css              All styling (Tailwind v4 import + plain CSS classes)
docs/                      Screenshots and the Figma Make prompts used
```

Stack: React 19, TypeScript, Vite 8, Tailwind CSS v4 (mostly plain CSS classes in `index.css`).

Key concepts in code:
- `Availability = Record<date, slotIndex[]>`, where `slotIndex = minutes / 15` (e.g. 09:00 = 36).
- `findMatches(responses, dates, duration, start, end)` returns every 15-min-aligned interval where every respondent has every slot.
- Diagonal drag lives in `AvailabilityCalendar` (`applyDrag`, `onGridPointerMove`) in `src/App.tsx`.

## Editing with Figma Make or another AI tool

- **Figma Make:** the live source of this prototype is the Make file `testHAIP` (owner: Tấn Bảo Võ). To work in Figma, ask for access to that file or duplicate it. To bring code from this repo into a Make file, upload the files from `src/` in the Make chat and ask Make to use them as the project source.
- **Other LLMs (Claude, ChatGPT, Cursor, Copilot, ...):** give the tool this repo or a zip of it and point it to [`AGENTS.md`](AGENTS.md), which lists the rules an AI should follow (design rules above, keep tests passing, don't break the drag selection).
- Prompts we already used in Figma Make are in [`docs/figma-make-prompts.md`](docs/figma-make-prompts.md) (useful for the D3 "AI Use" section).

After any change, run `pnpm test`, `pnpm typecheck` and `pnpm build`, and click through all four screens.
