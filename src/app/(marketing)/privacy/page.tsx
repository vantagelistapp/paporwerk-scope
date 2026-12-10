import Link from "next/link";
import type { Metadata } from "next";
import { LegalPage } from "@/components/marketing/legal";
import { pageMeta } from "@/components/marketing/seo";

export const metadata: Metadata = pageMeta(
  "/privacy",
  "Privacy policy",
  "What PAPORWERK Scope collects (including audio and photos), when AI providers are used, how data is stored and retained, customer share links, export, deletion, and our commitment not to sell your data.",
);

const TOC = [
  { id: "summary", label: "Summary" },
  { id: "collect", label: "What we collect" },
  { id: "use", label: "How we use it" },
  { id: "ai", label: "AI processing & providers" },
  { id: "storage", label: "Storage & security" },
  { id: "sharing", label: "Customer share links" },
  { id: "third-parties", label: "Who else sees data" },
  { id: "retention", label: "Retention" },
  { id: "rights", label: "Export, deletion & your rights" },
  { id: "deletion", label: "Deleting your account" },
  { id: "customers", label: "Your customers' information" },
  { id: "cookies", label: "Cookies & local storage" },
  { id: "changes", label: "Changes & contact" },
];

export default function PrivacyPage() {
  return (
    <LegalPage eyebrow="Legal" title="Privacy policy" toc={TOC} intro={<p>How PAPORWERK Scope handles the information you put into it — including voice recordings, photos, and details about your customers and their properties.</p>}>
      <h2 id="summary">Summary</h2>
      <ul>
        <li>We collect what you give us to do the job: account details, project content (recordings, transcripts, photos, measurements, scope items, documents) and basic usage data.</li>
        <li>Recordings and photos are kept in private storage, isolated per organization, and only served through short-lived signed links.</li>
        <li>Content is sent to an AI provider <strong>only when AI processing is enabled</strong> for your account, and only the content needed for that task.</li>
        <li>We <strong>do not sell</strong> your data, and we do not use it for advertising.</li>
        <li>You can export your data and ask us to delete it.</li>
      </ul>

      <h2 id="collect">What we collect</h2>
      <h3>Account information</h3>
      <p>Your name, email address, a securely hashed password, your organization name, and — if you add them — your company logo, address, phone number and document terms used for branding.</p>
      <h3>Project content</h3>
      <ul>
        <li><strong>Audio recordings</strong> you make during capture, and the transcripts produced from them. Original recordings and original transcript text are preserved; your edits are stored separately.</li>
        <li><strong>Photos</strong> you take or upload, including embedded metadata such as capture time and, if your device includes it, location. Annotations and captions are stored separately from the original image.</li>
        <li><strong>Measurements, scope items, prices, notes</strong> and the documents and revisions generated from them.</li>
        <li><strong>Property and customer details</strong> you enter, such as an address, a contact name, email or phone number.</li>
      </ul>
      <h3>Usage and technical data</h3>
      <p>Sign-in events, an audit trail of significant actions within your organization (for example, issuing a document or revoking a share link), counts of processing runs for plan limits, and standard server logs (IP address, browser type, timestamps) used for security and troubleshooting.</p>
      <h3>Push notification tokens</h3>
      <p>If you turn on push notifications on a device, we store that device&apos;s push token (from Apple, Google Firebase or your browser), the platform and app version, so we can deliver the notifications you chose. Turning push off, signing out on that device, or deleting your account removes it.</p>

      <h2 id="use">How we use it</h2>
      <ul>
        <li>To provide the service: transcribe, structure, store and render your content into documents.</li>
        <li>To enforce plan limits and the monthly AI spending cap.</li>
        <li>To keep the service secure, investigate abuse, and fix problems.</li>
        <li>To contact you about your account, security, or material changes to the service or these terms.</li>
      </ul>
      <p>We do not use your project content to train AI models, and we do not sell or rent it to anyone.</p>

      <h2 id="ai">AI processing & providers</h2>
      <p>By default, Scope works without a paid AI provider: speech recognition uses your browser&apos;s built-in capability where available (some browsers process speech through their vendor&apos;s own service under that vendor&apos;s terms), and work items are extracted by a rules-based engine on our servers.</p>
      <p>When AI processing with an external provider is enabled for your account, we send that provider only the content needed for the specific task — for example, an audio recording for transcription, a transcript for extraction into work items, or a photo for a suggested description. We only enable providers whose API terms do not allow them to use submitted content to train their models. Provider usage is metered and capped per plan.</p>
      <p>AI output is treated as a suggestion. It is labelled as such and does not appear in an issued document until you have reviewed it. Calculations (quantities, totals, taxes) are never performed by AI.</p>

      <h2 id="storage">Storage & security</h2>
      <ul>
        <li>Each organization&apos;s data is logically isolated, and every request is checked against the signed-in user&apos;s organization.</li>
        <li>Recordings and photos are stored in private object storage and are only accessible through signed links that expire after a short time.</li>
        <li>Passwords are stored as one-way hashes. Connections are encrypted in transit.</li>
        <li>Roles (owner, admin, member, viewer) control who in your organization can change what.</li>
      </ul>
      <p>No system is perfectly secure. If we become aware of a breach affecting your data, we will notify you without undue delay.</p>

      <h2 id="sharing">Customer share links</h2>
      <p>When you share a document, Scope creates a link containing a long random token. Anyone with that link can view that document revision and its included photos, without logging in. You can revoke a link at any time, after which it stops working.</p>
      <p>If the recipient acknowledges the document, we record the name they enter, the time and the revision they saw, and may record technical details such as IP address and browser, so that you have a record of review. This is not an electronic signature.</p>

      <h2 id="third-parties">Who else sees data</h2>
      <p>We use a limited number of service providers to run Scope — hosting, database, object storage, email delivery, and, only where enabled, AI processing. They process data on our behalf and only as needed to provide their service. We may disclose information if required by law, or to protect the rights and safety of users and the public. If the business is ever transferred, this policy will continue to apply to your data.</p>

      <h2 id="retention">Retention</h2>
      <ul>
        <li>Project content is kept for as long as your account exists, unless you delete it sooner.</li>
        <li>Deleted content is removed from active systems promptly and from backups on their normal rotation.</li>
        <li>Audit records and acknowledgment records may be retained for as long as the related documents exist, because they are part of the document history.</li>
        <li>Server logs are kept for a limited period for security purposes.</li>
      </ul>

      <h2 id="rights">Export, deletion & your rights</h2>
      <p>You can export projects, scope items and documents (CSV and PDF) at any time from within the app. You can delete individual photos and voice notes, and you can delete your account (and, where you are its only member, your organization) yourself in the app — see below. Depending on where you live, you may also have rights to access, correct, restrict or object to processing of your personal information; contact us through <Link href="/support">Support</Link> and we will respond within the time required by applicable law.</p>

      <h2 id="deletion">Deleting your account</h2>
      <p>Open <strong>More → Account → Delete account</strong> in the app or on the web (step-by-step: <Link href="/account-deletion">Delete your account</Link>). You confirm with your password, or with a fresh Apple / Google sign-in if your account has no password, and by typing DELETE. Deletion takes effect immediately.</p>
      <h3>What is deleted</h3>
      <ul>
        <li>Your account: name, email address, password hash, linked Apple / Google sign-ins (we also revoke Scope&apos;s access at Apple), every session on every device, push notification devices, notification settings, calendar subscription links and your Google Calendar connection (access revoked).</li>
        <li>Your membership in every organization.</li>
        <li>Any organization where you are the <strong>only member</strong>, with everything in it: projects, photos, recordings, transcripts, measurements, scope items, documents and PDFs, signatures and acknowledgment records, estimates, invoices and payment records, customers and properties, templates, schedule, integrations (QuickBooks access revoked) and stored files. Its Scope subscription is cancelled. Customer links to its documents and invoices stop working, so download anything you or your customers need first.</li>
        <li>If you are the only owner of an organization that has other members, you first make another member the owner, or choose to delete that organization as well (everyone in it then loses access).</li>
      </ul>
      <h3>What is kept, and why</h3>
      <ul>
        <li><strong>Organizations you leave keep their records.</strong> Projects, documents and invoices you worked on belong to that organization, which is responsible for them (for example for tax or contract records). Documents that were already issued or signed keep your name as preparer, because changing an issued or signed document would break its integrity check. Your account is removed from them; elsewhere you appear as a former member.</li>
        <li>In those organizations we remove your email address from the activity history and from invitation records, and the IP addresses recorded with your actions.</li>
        <li>A deletion record without your name or email (account identifier, affected organization identifiers, date and counts), kept to show that the deletion was carried out.</li>
        <li>If your organization ever paid for a plan, our payment processor Stripe keeps the subscription invoices and payment records it is legally required to keep. We do not delete a contractor&apos;s own Stripe account used for online invoice payments; that account belongs to them.</li>
        <li>Copies in database backups until those backups roll over on their normal schedule.</li>
      </ul>
      <p>If you can&apos;t sign in, contact us through <Link href="/support">Support</Link> from the email address on your account and we will delete it on your behalf.</p>

      <h2 id="customers">Your customers&apos; information</h2>
      <p>When you record details about your customers, tenants or their properties, you are responsible for having a lawful basis to do so and for telling them how you use Scope where required. For that information we act on your behalf; we use it only to provide the service to you.</p>
      <p>Please avoid recording people without their knowledge, and avoid capturing sensitive personal information that isn&apos;t needed for the job.</p>

      <h2 id="cookies">Cookies & local storage</h2>
      <p>We use a session cookie to keep you signed in, and your browser&apos;s local storage to remember your theme and to hold capture drafts on your device until they upload. We do not use third-party advertising or tracking cookies.</p>

      <h2 id="changes">Changes & contact</h2>
      <p>If we make material changes, we will update the date above and notify account holders in the app or by email before they take effect. Questions or requests: see <Link href="/support">Support</Link>.</p>
    </LegalPage>
  );
}
