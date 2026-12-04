import { guardTenantPage } from "@/lib/auth";
import { ensureLocalUser } from "@/lib/users";
import { bundlesFor } from "@/lib/menu/features";
import { getMenuFeatures } from "@/lib/menu/queries";
import { aiGatewayConfigured } from "@/lib/ai/models";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { companies } from "@/db/schema";
import {
  NAV_GROUPS,
  filterNavGroups,
  flattenNavItems,
  optionalNavItems,
} from "@/components/dashboard/nav";
import { MenuSettingsForm } from "@/components/menu/menu-settings-form";
import { SettingsPageHeader } from "@/components/settings/settings-page-header";

export default async function MenuSettingsPage() {
  const session = await guardTenantPage("workspace:read");
  const localUserId = await ensureLocalUser(session);
  const enabled = await getMenuFeatures(localUserId, session.companyId);

  const options = optionalNavItems(NAV_GROUPS, {
    permissionCheck: session.allows,
    entityType: session.entityType,
    aiAvailable: aiGatewayConfigured(),
  }).map((item) => ({ feature: item.feature, label: item.label }));

  // The pages left when every optional one is off, as the sidebar works them out.
  const [company] = await getDb()
    .select({ vatRegistered: companies.vatRegistered })
    .from(companies)
    .where(eq(companies.id, session.companyId))
    .limit(1);
  const alwaysShown = flattenNavItems(
    filterNavGroups(NAV_GROUPS, {
      permissionCheck: session.allows,
      entityType: session.entityType,
      aiAvailable: aiGatewayConfigured(),
      enabledFeatures: [],
      vatRegistered: company?.vatRegistered,
    }),
  ).map((item) => item.label);

  return (
    <div>
      <SettingsPageHeader
        title="Your menu"
        description="Choose which pages show in your own sidebar; hidden pages still work and can be found with search (⌘K)."
      />
      <MenuSettingsForm
        bundles={bundlesFor(session.entityType)}
        options={options}
        initialEnabled={enabled}
        entityType={session.entityType}
        alwaysShown={alwaysShown}
      />
    </div>
  );
}
