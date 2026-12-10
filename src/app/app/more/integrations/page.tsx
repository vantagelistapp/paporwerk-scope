import { AlertTriangle, BookOpenCheck, CalendarDays, CheckCircle2, CircleSlash, ExternalLink, Lock, Monitor, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Badge, LinkButton, PageHeader, buttonClass } from "@/components/ui";
import { DisconnectButton, QboSettingsForm, SyncNowButton, type ItemOption } from "@/components/integrations/controls";
import { SyncLogList, type SyncLogRow } from "@/components/integrations/sync-log";
import { requirePermission } from "@/server/auth/session";
import { integrationsOverview, listQboItems, type ConnState, type SyncLogView } from "@/server/services/integrations";
import { getOrgTimeZone } from "@/server/services/schedule";
import { errorText } from "@/server/integrations/errors";
import { dayKey, fmtDay, fmtTime } from "@/lib/schedule/time";
import { disconnectAction, saveQboSettingsAction, syncNowAction } from "./actions";
import { WebOnly, WebPurchaseOnly } from "@/components/shell/store-gate";

export const metadata = { title: "Integrations" };

const ERRORS: Record<string, string> = {
  state: "That connection attempt expired or didn't come from this session. Please try again.",
  cancelled: "Connection cancelled — nothing was changed.",
  provider: "The provider didn't complete the connection. Please try again in a minute.",
  scope: "Calendar access wasn't allowed, so Google Calendar isn't connected. Connect again and tick the calendar permission.",
  forbidden: "You don't have permission to connect this.",
  off: "This integration isn't switched on yet.",
  rate_limited: "Too many attempts. Wait a few minutes and try again.",
  unknown: "Unknown integration.",
};

function Panel({ icon, title, description, badge, children, testId }: { icon: React.ReactNode; title: string; description: string; badge?: React.ReactNode; children: React.ReactNode; testId: string }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5" data-testid={testId}>
      <div className="mb-4 flex items-start gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand [&>svg]:size-5">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 className="text-[16px] font-semibold">{title}</h2>
            {badge}
          </div>
          <p className="mt-0.5 text-sm text-muted">{description}</p>
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function StateBadge({ state }: { state: ConnState }) {
  if (state === "connected") return <Badge tone="success"><CheckCircle2 className="size-3.5" /> Connected</Badge>;
  if (state === "needs_reauth") return <Badge tone="warning">Needs reconnecting</Badge>;
  if (state === "off") return <Badge>Not set up</Badge>;
  if (state === "plan") return <Badge tone="info">Pro &amp; Business</Badge>;
  return <Badge>Not connected</Badge>;
}

function Off({ text, detail, testId }: { text: string; detail: string | null; testId: string }) {
  return (
    <div className="space-y-2" data-testid={testId}>
      <p className="flex items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-3 text-sm">
        <CircleSlash className="mt-0.5 size-4 shrink-0 text-muted" />
        <span>{text}</span>
      </p>
      {detail ? <p className="text-xs text-muted">Setup detail for your administrator: {detail}.</p> : null}
    </div>
  );
}

function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-xl bg-surface-2 px-3.5 py-3 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 truncate text-right font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function ErrorNote({ text }: { text: string }) {
  return (
    <p className="flex gap-2 rounded-xl border border-warning/40 bg-warning-soft px-3.5 py-3 text-sm" role="status">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" /> <span className="min-w-0 break-words">{text}</span>
    </p>
  );
}

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ connected?: string; error?: string; provider?: string }> }) {
  const s = await requirePermission("integrations.view");
  const ctx = s.ctx;
  const sp = await searchParams;
  const [o, tz] = await Promise.all([integrationsOverview(ctx), getOrgTimeZone(ctx)]);
  const when = (d: Date | null) => {
    if (!d) return "—";
    const today = dayKey(new Date(), tz);
    const k = dayKey(d, tz);
    return `${k === today ? "Today" : fmtDay(k, { month: "short", day: "numeric" })}, ${fmtTime(d, tz)}`;
  };
  const rows = (l: SyncLogView[]): SyncLogRow[] => l.map((r) => ({ id: r.id, entityType: r.entityType, entityLabel: r.entityLabel, action: r.action, status: r.status, attempt: r.attempt, error: r.error, when: when(r.at), next: r.nextAttemptAt ? when(r.nextAttemptAt) : null }));

  const q = o.quickbooks;
  let items: ItemOption[] = [];
  let itemsError: string | null = null;
  if (q?.state === "connected" && q.canManage) {
    try {
      items = (await listQboItems(ctx)).map((i) => ({ id: i.id, name: i.name, incomeAccount: i.incomeAccount }));
    } catch (e) {
      itemsError = `Couldn't load your QuickBooks products and services: ${errorText(e)}`;
    }
  }
  const g = o.google;
  const banner = sp.connected === "quickbooks" ? "QuickBooks is connected." : sp.connected === "google-calendar" ? "Google Calendar is connected. Your upcoming assigned events are being added now." : null;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHeader title="Integrations" back={{ href: "/app/more", label: "More" }} subtitle="Send your work to the tools you already use." />
      {banner ? (
        <p className="flex items-center gap-2 rounded-xl border border-success/30 bg-success-soft px-4 py-3 text-sm text-success" role="status" data-testid="integration-connected-banner">
          <CheckCircle2 className="size-4 shrink-0" /> {banner}
        </p>
      ) : null}
      {sp.error ? (
        <p className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger" role="alert" data-testid="integration-error-banner">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {ERRORS[sp.error] ?? ERRORS.provider}
        </p>
      ) : null}

      {q ? (
        <Panel
          testId="qbo-panel"
          icon={<BookOpenCheck />}
          title="QuickBooks Online"
          description="Customers, sent invoices, payments and voids go to your books automatically. One way: Paporwerk → QuickBooks."
          badge={<StateBadge state={q.state} />}
        >
          {q.state === "off" ? (
            <Off testId="qbo-off" text="QuickBooks sync isn't switched on yet. It needs an Intuit developer app to be set up for PAPORWERK Scope first." detail={q.setupIssue} />
          ) : q.state === "plan" ? (
            <div className="space-y-3">
              <WebPurchaseOnly native={<p className="text-sm text-muted">QuickBooks sync isn&apos;t included in your company&apos;s current plan.</p>}>
                <div className="space-y-3">
                <p className="text-sm text-muted">QuickBooks sync is part of the Pro and Business plans (you&apos;re on {q.planName}).</p>
                <LinkButton href="/app/more/plan" variant="accent">See plans</LinkButton>
                </div>
              </WebPurchaseOnly>
            </div>
          ) : q.state === "connected" ? (
            <>
              <Facts
                rows={[
                  ["Company", <span key="c" data-testid="qbo-company">{q.companyName ?? "QuickBooks company"}</span>],
                  ["Mode", q.environment === "sandbox" ? <Badge key="m" tone="info">Sandbox — test company</Badge> : <Badge key="m" tone="success">Live</Badge>],
                  ["Last sync", when(q.lastSyncAt)],
                  ["Invoices synced", <span key="n" className="tabular">{q.counts.synced}{q.counts.pending ? ` · ${q.counts.pending} waiting` : ""}{q.counts.failed ? ` · ${q.counts.failed} failed` : ""}</span>],
                ]}
              />
              {q.lastError ? <ErrorNote text={`Last problem (${when(q.lastErrorAt)}): ${q.lastError}`} /> : null}
              {!q.settings.itemId ? <ErrorNote text="Choose the QuickBooks product/service for invoice lines below — invoices can't sync until you do." /> : null}
              {q.canManage ? (
                <>
                  <QboSettingsForm items={items} itemsError={itemsError} initial={{ itemId: q.settings.itemId, taxMode: q.settings.taxMode, autoSync: q.settings.autoSync }} action={saveQboSettingsAction} />
                  <div className="flex flex-wrap items-start gap-2 border-t border-border pt-4">
                    <SyncNowButton provider="quickbooks" action={syncNowAction} />
                    <DisconnectButton provider="quickbooks" action={disconnectAction} what="QuickBooks" />
                  </div>
                </>
              ) : (
                <p className="flex items-center gap-2 text-sm text-muted"><Lock className="size-4 shrink-0" /> Only owners and admins can change QuickBooks settings.</p>
              )}
              <div>
                <h3 className="mb-2 text-xs font-semibold tracking-[0.12em] text-muted uppercase">Recent activity</h3>
                <SyncLogList rows={rows(q.log)} empty="Nothing synced yet. Invoices go to QuickBooks when you send them." />
              </div>
            </>
          ) : (
            <>
              {q.state === "needs_reauth" ? <ErrorNote text={q.lastError ?? "QuickBooks stopped accepting this connection. Reconnect to resume syncing."} /> : null}
              <ul className="space-y-1.5 text-sm text-muted">
                <li>• Clients are matched to existing QuickBooks customers by name or email before anything is created.</li>
                <li>• Only sent invoices sync; drafts stay here. Nothing is ever deleted in QuickBooks — voids are voided.</li>
              </ul>
              {q.canManage ? (
                <WebOnly native={<InBrowserNote what="QuickBooks" />}>
                  <a href="/api/integrations/quickbooks/start" className={buttonClass("primary", "md")} data-testid="qbo-connect">
                    {q.state === "needs_reauth" ? "Reconnect QuickBooks" : "Connect QuickBooks"} <ExternalLink className="size-3.5 opacity-70" />
                  </a>
                </WebOnly>
              ) : (
                <p className="flex items-center gap-2 text-sm text-muted"><Lock className="size-4 shrink-0" /> Ask an owner or admin to connect QuickBooks.</p>
              )}
              {q.environment === "sandbox" ? <p className="text-xs text-muted">Sandbox mode: connects to an Intuit test company, never real books.</p> : null}
            </>
          )}
        </Panel>
      ) : null}

      <Panel
        testId="gcal-panel"
        icon={<CalendarDays />}
        title="Google Calendar"
        description="Your assigned visits and work days appear in a separate “Paporwerk Scope” calendar in your own Google account. Just for you — each person connects their own."
        badge={<StateBadge state={g.state} />}
      >
        {g.state === "off" ? (
          <>
            <Off testId="gcal-off" text="Google Calendar sync isn't switched on yet." detail={g.setupIssue} />
            <p className="text-sm text-muted">
              Meanwhile, the free <Link href="/app/schedule/subscribe" className="font-medium text-brand underline-offset-2 hover:underline">calendar subscription link</Link> shows your schedule in Google, Apple or Outlook Calendar.
            </p>
          </>
        ) : g.state === "connected" ? (
          <>
            <Facts
              rows={[
                ["Google account", <span key="a" data-testid="gcal-account">{g.accountEmail ?? "Connected"}</span>],
                ["Calendar", g.calendarName ?? "Being created…"],
                ["Last sync", when(g.lastSyncAt)],
              ]}
            />
            {g.lastError ? <ErrorNote text={`Last problem (${when(g.lastErrorAt)}): ${g.lastError}`} /> : null}
            <p className="text-sm text-muted">Changes, cancellations and reassignments show up within a minute. Edit events here — changes made in Google are overwritten.</p>
            <div className="flex flex-wrap items-start gap-2">
              <SyncNowButton provider="google_calendar" action={syncNowAction} />
              <DisconnectButton provider="google_calendar" action={disconnectAction} what="Google Calendar" />
            </div>
            <div>
              <h3 className="mb-2 text-xs font-semibold tracking-[0.12em] text-muted uppercase">Recent activity</h3>
              <SyncLogList rows={rows(g.log)} empty="Nothing synced yet. Events you're assigned to appear here as they're added." />
            </div>
          </>
        ) : (
          <>
            {g.state === "needs_reauth" ? <ErrorNote text={g.lastError ?? "Google stopped accepting this connection. Reconnect to resume syncing."} /> : null}
            <p className="flex items-start gap-2 text-sm text-muted">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" />
              <span>Google asks you to allow one thing: making a calendar for Paporwerk Scope and managing the events in it. We can&apos;t see your other calendars or events.</span>
            </p>
            {g.canConnect ? (
              <WebOnly native={<InBrowserNote what="Google Calendar" />}>
                <a href="/api/integrations/google-calendar/start" className={buttonClass("primary", "md")} data-testid="gcal-connect">
                  {g.state === "needs_reauth" ? "Reconnect Google Calendar" : "Connect Google Calendar"} <ExternalLink className="size-3.5 opacity-70" />
                </a>
              </WebOnly>
            ) : null}
          </>
        )}
      </Panel>
    </div>
  );
}

/** In the app: connecting signs in on the provider's site, which only works in a browser. */
function InBrowserNote({ what }: { what: string }) {
  return (
    <p className="flex items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-muted" data-testid="connect-in-browser">
      <Monitor className="mt-0.5 size-4 shrink-0" />
      <span>To connect {what}, open Scope in a web browser on your computer or phone (More → Integrations). Once connected, syncing works here too.</span>
    </p>
  );
}
