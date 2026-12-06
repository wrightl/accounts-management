"use client";

import { useState, useTransition } from "react";
import { createCalendarLink, stopCalendarLink } from "@/actions/calendar-feed";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { toast } from "@/components/ui/toast";

/**
 * "Add to your calendar": a private link for Google, Outlook or Apple
 * Calendar. Only a hash is kept, so the link shows once, when it's made.
 */
export function CalendarLink({ madeOn }: { madeOn: string | null }) {
  const [url, setUrl] = useState<string | null>(null);
  const [hasLink, setHasLink] = useState(madeOn !== null);
  const [pending, startTransition] = useTransition();

  function make() {
    startTransition(async () => {
      const result = await createCalendarLink();
      if (!result.ok || !result.url) {
        toast(result.ok ? "Could not make the link" : result.error);
        return;
      }
      setUrl(result.url);
      setHasLink(true);
    });
  }

  function stop() {
    startTransition(async () => {
      const result = await stopCalendarLink();
      if (!result.ok) {
        toast(result.error);
        return;
      }
      setUrl(null);
      setHasLink(false);
      toast("Calendar link stopped");
    });
  }

  async function copy() {
    if (!url) return;
    await navigator.clipboard.writeText(url);
    toast("Link copied");
  }

  return (
    <Card>
      <h2 className="text-sm font-medium">Add to your calendar</h2>
      <p className="mt-1 text-xs text-muted">
        Tax and filing deadlines, and the day to start each one, in Google, Outlook or Apple
        Calendar. They keep themselves up to date. Invoices aren&apos;t included.
      </p>

      {url ? (
        <div className="mt-3 space-y-2">
          <label htmlFor="calendar-link" className="block text-sm">
            Copy this link now: it won&apos;t be shown again.
          </label>
          <div className="flex gap-2">
            <Input id="calendar-link" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" variant="secondary" onClick={copy}>
              Copy
            </Button>
          </div>
          <p className="text-xs text-muted">
            In Google Calendar, choose Other calendars, then From URL. In Outlook, Add calendar,
            then Subscribe from web. On an iPhone or Mac, add a subscribed calendar. Anyone with
            the link can see your deadlines, so keep it to yourself.
          </p>
        </div>
      ) : hasLink ? (
        <p className="mt-3 text-sm">
          You have a calendar link{madeOn ? `, made on ${madeOn}` : ""}. If you&apos;ve lost it or
          shared it by mistake, reset it: the old link stops working at once.
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-3">
        <Button type="button" variant="secondary" disabled={pending} onClick={make}>
          {hasLink ? "Reset link" : "Make calendar link"}
        </Button>
        {hasLink ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={stop}>
            Stop link
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
