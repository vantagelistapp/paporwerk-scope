import Link from "next/link";
import type { Metadata } from "next";
import { LegalPage } from "@/components/marketing/legal";
import { pageMeta } from "@/components/marketing/seo";

export const metadata: Metadata = pageMeta(
  "/terms",
  "Terms of service",
  "Plain-English terms for PAPORWERK Scope: acceptable use, your responsibility for documents you send, no professional certification, acknowledgments are not e-signatures, and provisional early-access pricing.",
);

const TOC = [
  { id: "agreement", label: "The agreement" },
  { id: "service", label: "What Scope is" },
  { id: "account", label: "Accounts & teams" },
  { id: "content", label: "Your content" },
  { id: "responsibility", label: "Documents you send" },
  { id: "no-certification", label: "No professional certification" },
  { id: "ai", label: "AI-assisted features" },
  { id: "acknowledgments", label: "Acknowledgments" },
  { id: "acceptable-use", label: "Acceptable use" },
  { id: "pricing", label: "Plans, limits & pricing" },
  { id: "availability", label: "Availability & offline use" },
  { id: "termination", label: "Ending the agreement" },
  { id: "liability", label: "Disclaimers & liability" },
  { id: "changes", label: "Changes" },
];

export default function TermsPage() {
  return (
    <LegalPage eyebrow="Legal" title="Terms of service" toc={TOC} intro={<p>The rules for using PAPORWERK Scope, written to be read. The short version: it&apos;s your content and your documents; we provide the tool; you check what you send.</p>}>
      <h2 id="agreement">The agreement</h2>
      <p>These terms are an agreement between you (and the organization you use Scope for, if any) and PAPORWERK (“we”, “us”). By creating an account or using Scope you agree to them. If you use Scope on behalf of a company, you confirm you are authorized to accept these terms for it.</p>

      <h2 id="service">What Scope is</h2>
      <p>Scope is a field documentation tool. It helps you capture observations (voice, photos, measurements) and turn them into documents such as scopes of work, condition reports, punch lists and change orders. It is not a CRM, a field-service management system, an accounting system, or a payment processor.</p>

      <h2 id="account">Accounts & teams</h2>
      <ul>
        <li>Keep your login credentials secure; you are responsible for activity under your account.</li>
        <li>Organization owners and admins control membership and roles, and are responsible for the people they invite.</li>
        <li>You must provide accurate account information and be old enough to form a binding contract where you live.</li>
      </ul>

      <h2 id="content">Your content</h2>
      <p>You own the content you put into Scope — recordings, photos, notes, measurements, prices and documents. You give us permission to store, process and display it only as needed to provide the service to you (including, where enabled, sending it to AI providers for the specific processing you request). You confirm you have the right to capture and upload that content, including any recordings or images of other people or their property.</p>

      <h2 id="responsibility">Documents you send</h2>
      <p><strong>You are responsible for every document you issue or share with a customer.</strong> Scope generates drafts; you decide what goes out. Before issuing, you should review descriptions, quantities, prices, exclusions and terms. Scope never sends a document, creates a commitment, or accepts work on your behalf automatically.</p>
      <p>Prices and totals are calculated from the values you enter. Scope does not provide pricing advice, and we are not responsible for estimates or quotes you give to your customers.</p>

      <h2 id="no-certification">No professional certification</h2>
      <p>Documents produced with Scope record observations and requested work. They are <strong>not</strong> structural, engineering, environmental, home-inspection or code-compliance reports, and Scope does not certify anything. You must not present a Scope document as a certified inspection or professional opinion that you are not qualified and licensed to give. See <Link href="/limitations">Limitations</Link>.</p>

      <h2 id="ai">AI-assisted features</h2>
      <p>Transcription, extraction of work items and photo descriptions may be produced automatically and can be wrong — for example, a misheard word or a misplaced item. AI-produced content is marked as a suggestion and must be reviewed by you. Scope is designed not to invent measurements, but you remain responsible for checking every item and quantity.</p>

      <h2 id="acknowledgments">Acknowledgments</h2>
      <p>A customer acknowledgment through a share link creates a record that a named person viewed a specific revision at a specific time. <strong>It is not an electronic signature</strong>, it does not by itself form a contract, and it is not a legally certified signing process. If you need a binding signature, use a dedicated signing method appropriate for your jurisdiction.</p>

      <h2 id="acceptable-use">Acceptable use</h2>
      <p>You agree not to:</p>
      <ul>
        <li>Upload unlawful content, or record or photograph people or private property without the right to do so.</li>
        <li>Use Scope to create false, fabricated or misleading records, including fake certifications or inspections.</li>
        <li>Access another organization&apos;s data, probe or bypass security or usage limits, or disrupt the service.</li>
        <li>Resell or provide the service to third parties as your own product without our written permission.</li>
        <li>Use automated means to extract data from the service other than the exports we provide.</li>
      </ul>
      <p>We may suspend accounts that break these rules or put other users at risk, and will tell you why where we can.</p>

      <h2 id="pricing">Plans, limits & pricing</h2>
      <ul>
        <li>Each plan has limits — for example active projects, monthly processing runs, team members, and a hard monthly cap on paid AI usage. When a limit is reached, the related feature pauses; you are not charged overage.</li>
        <li><strong>Early access:</strong> paid plans are not yet billed, and published prices are provisional and may change. We will give notice before any billing begins, and you will choose whether to continue on a paid plan.</li>
        <li>Once billing begins, plan fees, renewal and cancellation terms will be shown before you subscribe.</li>
      </ul>

      <h2 id="availability">Availability & offline use</h2>
      <p>We work to keep Scope available but do not guarantee uninterrupted service. Offline capture keeps drafts on your device until they upload; if the device is lost, reset or its storage is cleared before upload, those drafts can be lost. Upload important captures as soon as you are back in coverage.</p>

      <h2 id="termination">Ending the agreement</h2>
      <p>You can stop using Scope and request deletion of your account at any time. Export anything you want to keep first. We may end or suspend the service for an account that seriously or repeatedly breaches these terms, or if we discontinue the service — in which case we will give reasonable notice and an opportunity to export your data.</p>

      <h2 id="liability">Disclaimers & liability</h2>
      <p>Scope is provided “as is” during early access. To the extent permitted by law, we disclaim implied warranties, and we are not liable for indirect or consequential losses, lost profits, or losses arising from documents you issued, decisions made based on them, or AI-produced content you did not review. Nothing in these terms limits liability that cannot be limited by law.</p>

      <h2 id="changes">Changes</h2>
      <p>We may update these terms. For material changes we will notify account holders in advance, and the date above will change. Continued use after changes take effect means you accept them. Questions: <Link href="/support">Support</Link>.</p>
    </LegalPage>
  );
}
