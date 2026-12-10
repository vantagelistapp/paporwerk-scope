"use client";
import { useRouter } from "next/navigation";
import { Users } from "lucide-react";
import { cn } from "@/components/ui/cn";

/** Crew member filter (navigates; the page reads ?crew=). */
export function CrewFilter({ members, value, baseQuery, className }: { members: { userId: string; name: string }[]; value: string; baseQuery: string; className?: string }) {
  const router = useRouter();
  return (
    <label className={cn("relative flex min-w-0 items-center", className)}>
      <span className="sr-only">Crew member</span>
      <Users className="pointer-events-none absolute left-3 size-4 text-subtle" />
      <select
        data-testid="crew-filter"
        value={value}
        onChange={(e) => {
          const p = new URLSearchParams(baseQuery);
          if (e.target.value) p.set("crew", e.target.value);
          else p.delete("crew");
          p.delete("mine");
          router.push(`/app/schedule${p.toString() ? `?${p}` : ""}`);
        }}
        className="h-11 w-full min-w-0 appearance-none truncate rounded-xl border border-border bg-surface pr-3 pl-9 text-[15px] text-text shadow-card focus:border-ring focus:outline-none"
      >
        <option value="">Everyone</option>
        {members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
      </select>
    </label>
  );
}
