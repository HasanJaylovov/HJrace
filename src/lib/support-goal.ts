/**
 * The support page's monthly goal and the online side of supporting (cloudflare/api/support.ts): the month's total,
 * and the code a driver puts in their Buy Me a Coffee message so the Supporter badge finds their names.
 */
import { requestJson } from "@/lib/net/board-client";
import { onlineUrl } from "@/lib/net/online-config";

/** What I'm aiming for each month, in US dollars: the servers behind everything online, and more of my time on the game */
export const SUPPORT_GOAL_USD = 2000;

/**
 * The month's total shows from this share of the goal on: a bar that has barely started reads as "nobody does this"
 * and puts people off more than no bar at all
 */
export const SHOW_PROGRESS_FROM = 0.1;

export interface SupportProgress {
  /** This month so far, in US cents: coffees since the 1st plus every running subscription's monthly share */
  monthCents: number;
  monthlySupporters: number;
  supporters: number;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1e12 ? v : null);

export function parseSupportProgress(body: unknown): SupportProgress | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const monthCents = count(b.monthCents);
  const monthlySupporters = count(b.monthlySupporters);
  const supporters = count(b.supporters);
  if (b.ok !== true || monthCents === null || monthlySupporters === null || supporters === null) return null;
  return { monthCents, monthlySupporters, supporters };
}

/** The share of the goal to draw, or null while it is below SHOW_PROGRESS_FROM */
export function shownProgress(p: SupportProgress | null, goalUsd = SUPPORT_GOAL_USD): number | null {
  if (!p) return null;
  const share = p.monthCents / 100 / goalUsd;
  return share >= SHOW_PROGRESS_FROM ? Math.min(1, share) : null;
}

/** GET /api/support/progress; null with no online side, supporters switched off, or no answer */
export async function fetchSupportProgress(): Promise<SupportProgress | null> {
  const url = onlineUrl("/support/progress");
  if (!url) return null;
  const res = await requestJson(url, { method: "GET" }, true);
  return res && res.status === 200 ? parseSupportProgress(res.body) : null;
}

export interface SupporterCode {
  /** "LC-7K2M9Q" */
  code: string;
  /** This driver key's names already wear the Supporter badge */
  supporter: boolean;
  /** And a monthly or yearly subscription is running */
  monthly: boolean;
}

const CODE_RE = /^LC-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/;

export function parseSupporterCode(body: unknown): SupporterCode | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (b.ok !== true || typeof b.code !== "string" || !CODE_RE.test(b.code)) return null;
  return { code: b.code, supporter: b.supporter === true, monthly: b.monthly === true };
}

/** POST /api/support/code with this browser's driver key; null with no online side or no answer */
export async function fetchSupporterCode(driverKey: string): Promise<SupporterCode | null> {
  const url = onlineUrl("/support/code");
  if (!url) return null;
  const res = await requestJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driverKey }) });
  return res && res.status === 200 ? parseSupporterCode(res.body) : null;
}
