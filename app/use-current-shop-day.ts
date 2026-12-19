"use client";

import { createContext, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { localShopDay } from "../lib/invoice-dates";
import { shopDayAt } from "../lib/shop-day";
import type { CommittedPeriod } from "./bank-filters";

// One clock for the whole workspace. The server still determines an untouched
// transaction's day at save time, even when a draft survived a restart.
export const ShopDayContext = createContext<string | null>(null);

function subscribe(refresh: () => void) {
  let timer: number;
  const check = () => {
    window.clearTimeout(timer);
    refresh();
    // The configured cutoff has minute precision. Re-align after a clock
    // adjustment, sleep or a backgrounded tab, including a skipped midnight.
    timer = window.setTimeout(check, 60_000 - Date.now() % 60_000 + 10);
  };
  check();
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", check);
  document.addEventListener("visibilitychange", check);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("focus", check);
    window.removeEventListener("pageshow", check);
    document.removeEventListener("visibilitychange", check);
  };
}

export function useShopClock(dayCutoff = "00:00") {
  const read = () => shopDayAt(new Date(), dayCutoff);
  return useSyncExternalStore(subscribe, read, read);
}

export function useCurrentShopDay() {
  return useContext(ShopDayContext) ?? localShopDay();
}

// The untouched pair follows the shop clock. Editing either boundary pins
// both, including blank inputs and "all time", until the view is reopened.
export function useShopRange(today: string) {
  const [selected, setSelected] = useState<CommittedPeriod>(null);
  const from = selected?.from ?? today, to = selected?.to ?? today;
  const setFrom = (value: string) => setSelected(old => ({ from: value, to: old?.to ?? today }));
  const setTo = (value: string) => setSelected(old => ({ from: old?.from ?? today, to: value }));
  return [from, setFrom, to, setTo] as const;
}

// null is the explicit all-time choice, undefined is the live default.
export function useShopPeriod(today: string) {
  const [selection, setSelection] = useState<CommittedPeriod>();
  const period = useMemo(() => selection === undefined ? { from: today, to: today } : selection, [selection, today]);
  return [period, setSelection, selection === undefined] as const;
}
