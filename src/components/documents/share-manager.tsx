"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Link2, Loader2, XCircle } from "lucide-react";
import { Badge, Button, FormError, Select } from "@/components/ui";
import type { ActionResult } from "@/server/action";

export interface ShareLinkRow {
  id: string;
  revisionCode: string;
  state: "active" | "revoked" | "expired";
  allowAcknowledgment: boolean;
  expiresAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
  createdByName: string | null;
  ackCount: number;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");

export function ShareManager({
  docId,
  revisionId,
  revisionCode,
  shareable,
  blockedReason,
  canEdit,
  links,
  createAction,
  revokeAction,
}: {
  docId: string;
  revisionId: string;
  revisionCode: string;
  shareable: boolean;
  blockedReason: string | null;
  canEdit: boolean;
  links: ShareLinkRow[];
  createAction: (docId: string, revisionId: string, input: { expiresInDays: number | null; allowAcknowledgment: boolean }) => Promise<ActionResult<{ url: string }>>;
  revokeAction: (docId: string, linkId: string) => Promise<ActionResult<null>>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [expiry, setExpiry] = useState("30");
  const [allowAck, setAllowAck] = useState(true);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const create = () => {
    setError(null);
    start(async () => {
      const r = await createAction(docId, revisionId, { expiresInDays: expiry ? Number(expiry) : null, allowAcknowledgment: allowAck });
      if (!r.ok) return setError(r.error);
      setUrl(r.data.url);
      setCopied(false);
      router.refresh();
    });
  };
  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const revoke = (id: string) => {
    setError(null);
    start(async () => {
      const r = await revokeAction(docId, id);
      if (!r.ok) setError(r.error);
      router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      {canEdit ? (
        shareable ? (
          <div className="space-y-3">
            <div className="grid grid-cols-[1fr_auto] items-end gap-2">
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium">Link expires</span>
                <Select value={expiry} onChange={(e) => setExpiry(e.target.value)}>
                  <option value="7">In 7 days</option>
                  <option value="30">In 30 days</option>
                  <option value="90">In 90 days</option>
                  <option value="">Never (until revoked)</option>
                </Select>
              </label>
              <Button onClick={create} disabled={pending} className="h-12">
                {pending ? <Loader2 className="size-4 animate-spin" /> : <Link2 className="size-4" />} Create link
              </Button>
            </div>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" className="size-5 accent-[var(--brand)]" checked={allowAck} onChange={(e) => setAllowAck(e.target.checked)} />
              Let the recipient record an acknowledgment of review
            </label>
            {url ? (
              <div className="space-y-2 rounded-xl border border-success/30 bg-success-soft p-3">
                <p className="text-sm font-medium text-success">Link for {revisionCode} created. Copy it now — it is shown only once.</p>
                <div className="flex gap-2">
                  <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="h-11 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 font-mono text-[13px]" aria-label="Share link" />
                  <Button variant="secondary" onClick={copy} aria-label="Copy link">
                    {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted">{blockedReason}</p>
        )
      ) : null}
      <FormError message={error} />
      {links.length ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {links.map((l) => (
            <li key={l.id} className="flex items-start gap-3 px-3 py-3">
              <div className="min-w-0 flex-1 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{l.revisionCode}</span>
                  <Badge tone={l.state === "active" ? "success" : "neutral"}>{l.state === "active" ? "Active" : l.state === "revoked" ? "Revoked" : "Expired"}</Badge>
                  {!l.allowAcknowledgment ? <Badge>View only</Badge> : null}
                </div>
                <p className="mt-0.5 text-muted">
                  {l.viewCount} view{l.viewCount === 1 ? "" : "s"}
                  {l.lastViewedAt ? ` · last ${fmt(l.lastViewedAt)}` : ""}
                  {l.ackCount ? ` · ${l.ackCount} response${l.ackCount === 1 ? "" : "s"}` : ""}
                </p>
                <p className="text-xs text-subtle">
                  Created {fmt(l.createdAt)}
                  {l.createdByName ? ` by ${l.createdByName}` : ""}
                  {l.expiresAt ? ` · ${l.state === "expired" ? "expired" : "expires"} ${fmt(l.expiresAt)}` : " · no expiry"}
                </p>
              </div>
              {canEdit && l.state === "active" ? (
                <Button variant="ghost" size="md" onClick={() => revoke(l.id)} disabled={pending} aria-label={`Revoke link for ${l.revisionCode}`}>
                  <XCircle className="size-4" /> Revoke
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No share links yet.</p>
      )}
    </div>
  );
}
