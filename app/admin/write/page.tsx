import { redirect } from "next/navigation";
import { AdminManualWriteEditor } from "@/components/admin/admin-manual-write-editor";
import { getAdminSessionFromCookies, isAdminConfigured } from "@/lib/admin-auth";

// The session check needs runtime env + cookies; a static prerender baked the
// build-time redirect to /admin/login even for signed-in admins.
export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function AdminManualWritePage() {
  if (!isAdminConfigured()) redirect("/admin/login");
  const hasSession = await getAdminSessionFromCookies();
  if (!hasSession) redirect("/admin/login");

  return (
    <main className="min-h-screen bg-background">
      <AdminManualWriteEditor />
    </main>
  );
}
