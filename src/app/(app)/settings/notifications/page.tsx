import { Inbox } from "lucide-react";
import { guardTenantPage } from "@/lib/auth";
import { ensureLocalUser } from "@/lib/users";
import {
  loadCompanyChannelDefaults,
  loadHidePushDetails,
  loadUserChannelOverrides,
  mergeChannelPrefs,
} from "@/lib/notifications";
import { LockScreenPrivacy } from "@/components/notifications/lock-screen-privacy";
import { NotificationPrefsForm } from "@/components/notifications/notification-prefs-form";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { SettingsPageHeader, SETTINGS_FORM_WIDTH } from "@/components/settings/settings-page-header";
import { DeadlineReminderSteps } from "@/components/notifications/deadline-reminder-steps";
import { CalendarLink } from "@/components/notifications/calendar-link";
import { activeCalendarFeed } from "@/lib/calendar/feeds";
import { loadReminderSteps } from "@/lib/deadlines/reminders";
import { formatIsoDateLong, todayIsoDate } from "@/lib/dates";

export default async function NotificationSettingsPage() {
  const session = await guardTenantPage("workspace:read");
  const userId =
    session.localUserId ?? (await ensureLocalUser(session));
  const canManageCompany = session.allows("settings:manage");
  const seesDeadlines = session.allows("filing:read");

  const [companyDefaults, userOverrides, hidePushDetails, reminderSteps, calendarFeed] = await Promise.all([
    loadCompanyChannelDefaults(session.companyId),
    loadUserChannelOverrides(userId, session.companyId),
    loadHidePushDetails(userId, session.companyId),
    seesDeadlines ? loadReminderSteps(userId, session.companyId) : null,
    seesDeadlines ? activeCalendarFeed(session.companyId, userId) : null,
  ]);

  return (
    <div>
      <SettingsPageHeader
        title="Notifications"
        description="Which events reach you in the app, by email, or as push alerts."
        actions={
          <Link href="/inbox" className={buttonClasses("secondary")}>
            <Inbox className="h-4 w-4" />
            Open inbox
          </Link>
        }
      />
      <div className={`${SETTINGS_FORM_WIDTH} space-y-10`}>
        {canManageCompany ? (
          <NotificationPrefsForm
            mode="company"
            initial={companyDefaults}
          />
        ) : null}

        <NotificationPrefsForm
          mode="user"
          initial={mergeChannelPrefs(companyDefaults, userOverrides)}
          showPushEnable
        />

        {reminderSteps ? <DeadlineReminderSteps initial={reminderSteps} /> : null}

        {seesDeadlines ? (
          <CalendarLink
            madeOn={calendarFeed ? formatIsoDateLong(todayIsoDate(calendarFeed.createdAt)) : null}
          />
        ) : null}

        <LockScreenPrivacy initial={hidePushDetails} />
      </div>
    </div>
  );
}
