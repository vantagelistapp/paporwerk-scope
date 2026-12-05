import { requireSession } from "@/server/auth/session";
import { PageHeader } from "@/components/ui";

// Placeholder — Lane J (dashboard) replaces this.
export default async function HomePage() {
  const s = await requireSession();
  return <PageHeader title={`Hello, ${s.user.name.split(" ")[0]}`} subtitle={s.org.name} />;
}
