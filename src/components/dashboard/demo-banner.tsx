'use client';

import Link from 'next/link';
import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { resetCurrentDemoCompany } from '@/actions/demo';
import { useAlert } from '@/components/ui/alert-dialog';
import { calloutTones } from '@/components/ui/callout';
import { toast } from '@/components/ui/toast';
import { DisplayDate } from '@/components/date-format-provider';
import { cn } from '@/lib/utils';

/**
 * Shown across the top of every page in a demo company, so nobody mistakes
 * its made-up books for real ones. Admins can rebuild the sample data.
 */
export function DemoBanner({
    canReset,
    expiresAt = null,
    ownCompany = true,
}: {
    canReset: boolean;
    /** A prospect's own copy: when it's deleted. */
    expiresAt?: string | null;
    /** Whether the person has a real business of their own to go back to. */
    ownCompany?: boolean;
}) {
    const router = useRouter();
    const { confirm, alert } = useAlert();
    const [pending, start] = useTransition();

    return (
        <div
            data-demo-banner
            className={cn(
                'flex flex-wrap items-center justify-between gap-2 px-6 py-2 text-sm text-foreground',
                calloutTones.info,
            )}
        >
            <span>
                You&apos;re exploring a demo company. The books are made up, and
                nothing here is sent to HMRC, clients or anyone else.
                {expiresAt ? (
                    <>
                        {' '}
                        This copy is yours until <DisplayDate value={expiresAt} />.
                    </>
                ) : null}
            </span>
            <span className="flex flex-wrap items-center gap-4">
            {expiresAt && !ownCompany ? (
                <Link href="/onboarding" className="font-medium underline underline-offset-2">
                    Set up your own business
                </Link>
            ) : null}
            {canReset ? (
                <button
                    type="button"
                    className="font-medium underline underline-offset-2 disabled:opacity-60"
                    disabled={pending}
                    onClick={async () => {
                        // Confirm must run outside startTransition, or the dialog waits on it.
                        const ok = await confirm({
                            title: 'Reset demo data?',
                            message:
                                'Everything in this demo company, including anything you added, is replaced with fresh sample data dated up to today. It takes up to a minute.',
                            confirmLabel: 'Reset demo data',
                        });
                        if (!ok) return;
                        start(async () => {
                            const result = await resetCurrentDemoCompany();
                            if (result.ok) {
                                toast('Demo data rebuilt up to today.');
                                router.refresh();
                                return;
                            }
                            void alert({
                                title: "Couldn't reset the demo data",
                                message: result.error,
                            });
                        });
                    }}
                >
                    {pending ? 'Resetting…' : 'Reset demo data'}
                </button>
            ) : null}
            </span>
        </div>
    );
}
