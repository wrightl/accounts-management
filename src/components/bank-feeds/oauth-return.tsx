"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { takePendingLink } from "@/components/bank-feeds/plaid-link";
import { useBankConnect } from "@/components/bank-feeds/use-bank-connect";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldError } from "@/components/ui/form";

/** The page a bank sends people back to mid-way through Plaid Link. */
export function BankFeedsOAuthReturn() {
  const { resume, pending, error } = useBankConnect();
  const [lost, setLost] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const link = takePendingLink();
    if (!link) {
      // Browser storage is only readable in the browser, so this can't be worked out while rendering.
      void Promise.resolve().then(() => setLost(true));
      return;
    }
    resume(link, window.location.href);
  }, [resume]);

  return (
    <Card className="max-w-2xl space-y-3">
      {lost ? (
        <>
          <p>
            Alfa couldn&apos;t pick up where you left off. This happens if the bank sent you back to a different
            browser from the one you started in, or you took more than 30 minutes. Start again from Bank feeds.
          </p>
          <Link href="/settings/bank-feeds" className={buttonClasses("primary")}>
            Back to Bank feeds
          </Link>
        </>
      ) : (
        <p>{pending ? "Finishing connecting your bank…" : "Back from your bank."}</p>
      )}
      {error ? (
        <>
          <FieldError>{error}</FieldError>
          <Link href="/settings/bank-feeds" className={buttonClasses("ghost")}>
            Back to Bank feeds
          </Link>
        </>
      ) : null}
    </Card>
  );
}
