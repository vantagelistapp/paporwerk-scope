"use client";
import { useSyncExternalStore } from "react";

export type DayPart = "morning" | "afternoon" | "evening";
export function dayPart(hour: number): DayPart {
  return hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 17 ? "afternoon" : "evening";
}

const noop = () => () => {};
/** "Good morning." etc. from the device clock; the server (which doesn't know the user's time zone) renders "Hello." */
export function Greeting({ className }: { className?: string }) {
  const part = useSyncExternalStore(noop, () => dayPart(new Date().getHours()), () => null);
  return <h1 className={className}>{part ? `Good ${part}.` : "Hello."}</h1>;
}
