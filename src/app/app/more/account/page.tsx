import { LogOut } from "lucide-react";
import { Button, Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { requireSession } from "@/server/auth/session";
import { userOrgs } from "@/server/services/accounts";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { logoutAction } from "@/app/(auth)/actions";
import { NameForm, OrgSwitcher, PasswordForm } from "@/components/settings/account-forms";

export const metadata = { title: "Account" };

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member", viewer: "Viewer" };

export default async function AccountPage() {
  const s = await requireSession();
  const orgs = await userOrgs(s.user.id);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="Account" back={{ href: "/app/more", label: "More" }} subtitle={`${s.user.email} · ${ROLE_LABEL[s.role] ?? s.role} at ${s.org.name}`} className="mb-0 sm:mb-0" />
      <Card>
        <CardHeader title="Your name" description="Shown on documents you prepare and in project activity." />
        <CardBody><NameForm name={s.user.name} /></CardBody>
      </Card>
      <Card>
        <CardHeader title="Appearance" />
        <CardBody><ThemeToggle /></CardBody>
      </Card>
      {orgs.length > 1 && (
        <Card>
          <CardHeader title="Organization" description="You belong to more than one organization." />
          <CardBody><OrgSwitcher current={s.org.id} orgs={orgs.map((o) => ({ id: o.id, name: o.name, role: ROLE_LABEL[o.role] ?? o.role }))} /></CardBody>
        </Card>
      )}
      <Card>
        <CardHeader title="Change password" description="You'll stay signed in here; other devices will be signed out." />
        <CardBody><PasswordForm /></CardBody>
      </Card>
      <form action={logoutAction}>
        <Button type="submit" variant="secondary" size="lg" className="w-full sm:w-auto"><LogOut className="size-5" /> Log out</Button>
      </form>
    </div>
  );
}
