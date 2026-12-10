import { Download, FileArchive, FileJson, FileSpreadsheet, Image as ImageIcon, ShieldCheck } from "lucide-react";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { requirePermission } from "@/server/auth/session";
import { ROLE_RANK } from "@/lib/contracts/domain";
import { exportSummary } from "@/server/services/exports";

export const metadata = { title: "Export data" };

const mb = (b: number) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(b < 10 * 1048576 ? 1 : 0)} MB`);

export default async function ExportPage() {
  const s = await requirePermission("org.view");
  const isAdmin = ROLE_RANK[s.role] >= ROLE_RANK.admin;
  const sum = await exportSummary(s.ctx);
  const tooBig = sum.mediaBytes > sum.maxBytes;
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader back={{ href: "/app/more", label: "More" }} title="Export data" subtitle="Your records are yours. Download everything at any time." />
      <Card className="mb-5">
        <CardHeader title="Full organization export" description={`${s.org.name} · one .zip file`} />
        <CardBody className="space-y-4">
          <ul className="space-y-3 text-[15px]">
            <li className="flex gap-3">
              <FileJson className="mt-0.5 size-5 shrink-0 text-brand" />
              <span>
                <span className="font-medium">data/*.json</span> — every record that belongs to your organization: {sum.projects} project{sum.projects === 1 ? "" : "s"}, properties, customers, observations, transcripts, scope items, measurements, pricing, punch lists, change orders, documents and revisions, share links and acknowledgments, and the activity log.
              </span>
            </li>
            <li className="flex gap-3">
              <FileSpreadsheet className="mt-0.5 size-5 shrink-0 text-brand" />
              <span>
                <span className="font-medium">csv/*.csv</span> — spreadsheet copies of projects, scope items, punch items and measurements.
              </span>
            </li>
            <li className="flex gap-3">
              <ImageIcon className="mt-0.5 size-5 shrink-0 text-brand" />
              <span>
                <span className="font-medium">media/</span> — {sum.photos.count} original photo{sum.photos.count === 1 ? "" : "s"} and {sum.recordings.count} audio recording{sum.recordings.count === 1 ? "" : "s"} exactly as uploaded ({mb(sum.mediaBytes)}), plus generated document PDFs.
              </span>
            </li>
            <li className="flex gap-3">
              <ShieldCheck className="mt-0.5 size-5 shrink-0 text-brand" />
              <span>
                <span className="font-medium">manifest.json</span> — row counts and a SHA-256 checksum for every media file. Passwords, sessions and share-link secrets are never exported.
              </span>
            </li>
          </ul>
          {tooBig ? (
            <p className="rounded-xl bg-warning-soft px-4 py-3 text-sm">
              Your media ({mb(sum.mediaBytes)}) is above the {mb(sum.maxBytes)} single-download limit, so media files will be left out of the download and listed in the manifest instead. Contact support for a bulk media transfer.
            </p>
          ) : null}
          {isAdmin ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              <a href="/api/export/org" className={buttonClass("primary", "lg")} download>
                <Download className="size-5" /> Download full export
              </a>
              <a href="/api/export/org?media=0" className={buttonClass("secondary", "lg")} download>
                <FileArchive className="size-5" /> Data only (no media)
              </a>
            </div>
          ) : (
            <p className="rounded-xl bg-surface-2 px-4 py-3 text-sm text-muted">Only organization owners and admins can download a full export.</p>
          )}
          <p className="text-sm text-muted">Large exports can take a minute to prepare. Keep this page open until the download starts.</p>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Single documents" description="Each document's PDF and a CSV of its scope items are available from the document page (Documents → open a document → PDF / CSV)." />
      </Card>
    </div>
  );
}
