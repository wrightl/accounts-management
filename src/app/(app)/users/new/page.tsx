import { guardTenantPage } from "@/lib/auth";
import { UserForm } from "@/components/users/user-form";
import { SettingsPageHeader } from "@/components/settings/settings-page-header";
import { SetupStepBanner } from "@/components/data-onboarding/setup-step-banner";
import { INVITABLE_ROLES } from "@/lib/roles";

export default async function NewUserPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { entityType } = await guardTenantPage("users:manage");
  const sp = await searchParams;
  const role = INVITABLE_ROLES.find((r) => r === sp.role);

  return (
    <div>
      <SettingsPageHeader title="Invite user" backHref="/users" backLabel="Users" />
      {role === "accountant" ? (
        <SetupStepBanner stepId="accountant" entityType={entityType} from={sp.from} />
      ) : null}
      <UserForm mode="invite" defaultRole={role} />
    </div>
  );
}
