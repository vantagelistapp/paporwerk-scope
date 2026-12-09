"use client";
import { useRef, useState, useTransition } from "react";
import { ImageOff, Upload } from "lucide-react";
import { Button, Card, CardBody, FormError } from "@/components/ui";
import { useRouter } from "next/navigation";
import { removeLogoAction } from "@/app/app/more/company/actions";

export function LogoUploader({ url, canEdit }: { url: string | null; canEdit: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(url);
  const router = useRouter();

  const onFile = (f: File | undefined) => {
    if (!f) return;
    setError(null);
    const fd = new FormData();
    fd.set("logo", f);
    start(async () => {
      // Route handler, not a Server Action: keeps the global action body limit small.
      try {
        const res = await fetch("/api/uploads/logo", { method: "POST", body: fd, credentials: "same-origin" });
        const body = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
        if (!res.ok || !body?.url) setError(body?.error ?? `Upload failed (${res.status})`);
        else {
          setPreview(body.url);
          router.refresh();
        }
      } catch {
        setError("No connection. Try again when you're online.");
      }
      if (input.current) input.current.value = "";
    });
  };

  return (
    <Card className="mb-6">
      <CardBody className="flex flex-wrap items-center gap-4">
        <div className="flex h-20 w-32 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element -- signed private media URL */}
          {preview ? <img src={preview} alt="Company logo" className="max-h-full max-w-full object-contain p-2" /> : <ImageOff className="size-6 text-subtle" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-medium">Logo</p>
          <p className="text-sm text-muted">PNG, JPEG or WebP. A wide logo on a transparent or white background prints best.</p>
          {canEdit && (
            <div className="mt-3 flex flex-wrap gap-2">
              <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" id="logo-file" onChange={(e) => onFile(e.target.files?.[0])} />
              <Button variant="secondary" disabled={pending} onClick={() => input.current?.click()}>
                <Upload className="size-4" /> {pending ? "Uploading…" : preview ? "Replace logo" : "Upload logo"}
              </Button>
              {preview && (
                <Button variant="ghost" disabled={pending} onClick={() => start(async () => { const r = await removeLogoAction(); if (r.ok) setPreview(null); else setError(r.error); })}>
                  Remove
                </Button>
              )}
            </div>
          )}
          <div className="mt-2"><FormError message={error} /></div>
        </div>
      </CardBody>
    </Card>
  );
}
