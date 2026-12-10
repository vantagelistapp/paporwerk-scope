"use client";
import { useState, useTransition } from "react";
import { CalendarSync, Check, Copy, KeyRound, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { Button, Card, CardBody, FormError, Input } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { createFeedAction, revokeFeedAction } from "@/app/app/schedule/actions";

/**
 * Private iCal link: generated once (only a hash is stored, so the link is shown right after
 * creating it), can be regenerated (old link stops) or turned off.
 */
export function FeedManager({ canAll, feed }: { canAll: boolean; feed: { scope: string; createdLabel: string; lastAccessedLabel: string | null } | null }) {
  const [scope, setScope] = useState<"mine" | "all">(feed?.scope === "all" ? "all" : "mine");
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const generate = () => start(async () => {
    setError(null);
    const r = await createFeedAction(scope);
    if (r.ok) setUrl(r.data.url);
    else setError(r.error);
  });
  const revoke = () => start(async () => {
    setError(null);
    const r = await revokeFeedAction();
    if (r.ok) setUrl(null);
    else setError(r.error);
  });
  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy — press and hold the link to copy it.");
    }
  };
  const webcal = url?.replace(/^https?:/, "webcal:");
  const active = !!url || !!feed;
  const opt = (on: boolean) => cn("flex min-h-14 w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-left", on ? "border-brand bg-brand-soft/60" : "border-border bg-surface hover:bg-surface-2");

  return (
    <div className="space-y-4">
      <Card>
        <CardBody className="flex gap-3.5">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><CalendarSync className="size-5" /></span>
          <div>
            <h2 className="font-semibold">See your schedule in Google, Apple or Outlook Calendar</h2>
            <p className="mt-0.5 text-sm text-muted">A private link your calendar app checks every few hours. Changes here show up there automatically — free, no account linking.</p>
          </div>
        </CardBody>
      </Card>

      <FormError message={error} />

      {canAll && (
        <div className="space-y-2" role="radiogroup" aria-label="What to include">
          <button type="button" role="radio" aria-checked={scope === "mine"} className={opt(scope === "mine")} onClick={() => setScope("mine")}>
            <span className={cn("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2", scope === "mine" ? "border-brand" : "border-border-strong")}>{scope === "mine" && <span className="size-2.5 rounded-full bg-brand" />}</span>
            <span><span className="block text-[15px] font-medium">Only events I&apos;m on</span><span className="block text-sm text-muted">Visits and work days you&apos;re assigned to.</span></span>
          </button>
          <button type="button" role="radio" aria-checked={scope === "all"} className={opt(scope === "all")} onClick={() => setScope("all")}>
            <span className={cn("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2", scope === "all" ? "border-brand" : "border-border-strong")}>{scope === "all" && <span className="size-2.5 rounded-full bg-brand" />}</span>
            <span><span className="block text-[15px] font-medium">Everything on the company schedule</span><span className="block text-sm text-muted">Every crew member&apos;s events.</span></span>
          </button>
        </div>
      )}

      {url ? (
        <Card className="border-brand/40">
          <CardBody className="space-y-3">
            <p className="flex items-center gap-2 text-sm font-semibold text-success"><ShieldCheck className="size-4" /> Your private calendar link</p>
            <Input readOnly value={url} data-testid="feed-url" onFocus={(e) => e.currentTarget.select()} className="font-mono text-[13px]" />
            <p className="text-sm text-muted">Copy it now — for your security it is shown only once. Anyone with the link can see these events.</p>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={copy}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? "Copied" : "Copy link"}</Button>
              <a href={webcal} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-brand bg-cta px-4 text-[15px] font-semibold text-brand-fg shadow-glow">Open in Calendar</a>
            </div>
          </CardBody>
        </Card>
      ) : feed ? (
        <Card>
          <CardBody className="space-y-1">
            <p className="flex items-center gap-2 text-[15px] font-semibold"><KeyRound className="size-4 text-success" /> Subscription link is on</p>
            <p className="text-sm text-muted">{feed.scope === "all" ? "Whole company schedule" : "Events you're on"} · created {feed.createdLabel}</p>
            <p className="text-sm text-muted">{feed.lastAccessedLabel ? `Last checked by your calendar ${feed.lastAccessedLabel}` : "Not checked by a calendar app yet"}</p>
            <p className="pt-1 text-sm text-muted">Lost the link? Make a new one — the old one stops working.</p>
          </CardBody>
        </Card>
      ) : null}

      <Button size="lg" className="w-full" variant={active ? "secondary" : "primary"} disabled={pending} onClick={generate} data-testid="feed-generate">
        {active ? <RefreshCw className="size-5" /> : <CalendarSync className="size-5" />} {active ? "Make a new link" : "Create my calendar link"}
      </Button>
      {active && (
        <Button size="lg" variant="ghost" className="w-full text-danger!" disabled={pending} onClick={revoke} data-testid="feed-revoke">
          <XCircle className="size-5" /> Turn off link
        </Button>
      )}

      <section className="rounded-2xl border border-border bg-surface p-4 text-sm text-muted">
        <h3 className="mb-2 text-[15px] font-semibold text-text">How to add it</h3>
        <ul className="list-disc space-y-1.5 pl-5">
          <li><span className="font-medium text-text">iPhone / Mac:</span> tap “Open in Calendar”, or Settings → Calendar → Accounts → Add Subscribed Calendar and paste the link.</li>
          <li><span className="font-medium text-text">Google Calendar:</span> on a computer, Other calendars → + → From URL, paste the link. It then shows on your phone too.</li>
          <li><span className="font-medium text-text">Outlook:</span> Add calendar → Subscribe from web.</li>
        </ul>
        <p className="mt-2">Calendar apps refresh subscriptions on their own schedule (Google can take several hours). To add a single event right away, open it and tap “Add to calendar”.</p>
      </section>
    </div>
  );
}
