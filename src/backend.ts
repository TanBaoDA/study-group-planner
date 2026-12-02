import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Availability, Respondent } from "./planner";

/**
 * Shared storage in Supabase. The app talks only to the database functions in
 * supabase/schema.sql; the tables themselves are closed to the browser.
 * Without VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY the app keeps everything in memory (prototype).
 */
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const supabase: SupabaseClient | null =
  url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;

export type StoredEvent = {
  id: string;
  title: string;
  duration: number;
  dates: string[];
  open_times: Availability;
  response_count: number;
};

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error("No database configured");
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const createEvent = (title: string, duration: number, dates: string[], open: Availability) =>
  call<{ id: string; manage_token: string }>("create_event", {
    p_title: title,
    p_duration: duration,
    p_dates: dates,
    p_open: open,
  });

export const getEvent = (id: string) => call<StoredEvent | null>("get_event", { p_event: id });

export const updateEvent = (
  id: string,
  manage: string,
  title: string,
  duration: number,
  dates: string[],
  open: Availability,
) =>
  call<StoredEvent>("update_event", {
    p_event: id,
    p_manage: manage,
    p_title: title,
    p_duration: duration,
    p_dates: dates,
    p_open: open,
  });

export const submitResponse = (
  event: string,
  name: string,
  availability: Availability,
  mine?: { id: string; edit_token: string } | null,
) =>
  call<{ id: string; edit_token: string }>("submit_response", {
    p_event: event,
    p_name: name,
    p_availability: availability,
    p_response: mine?.id ?? null,
    p_edit_token: mine?.edit_token ?? null,
  });

export const getMyResponse = (id: string, editToken: string) =>
  call<Respondent | null>("get_my_response", { p_response: id, p_edit_token: editToken });

export const getResults = (event: string, manage: string) =>
  call<Respondent[]>("get_results", { p_event: event, p_manage: manage });

/** The participant's own answer is remembered in this browser, so they can change it later. */
const mineKey = (event: string) => `studi-response-${event}`;
export function loadMine(event: string): { id: string; edit_token: string } | null {
  try {
    const raw = localStorage.getItem(mineKey(event));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
export function saveMine(event: string, mine: { id: string; edit_token: string }) {
  try {
    localStorage.setItem(mineKey(event), JSON.stringify(mine));
  } catch {
    /* private mode: the answer is still saved, only not editable later from this browser */
  }
}

/** The organiser's private token is remembered too, so a reload keeps the event. */
const manageKey = (event: string) => `studi-manage-${event}`;
export function loadManage(event: string): string | null {
  try {
    return localStorage.getItem(manageKey(event));
  } catch {
    return null;
  }
}
export function saveManage(event: string, token: string) {
  try {
    localStorage.setItem(manageKey(event), token);
  } catch {
    /* ignore */
  }
}
