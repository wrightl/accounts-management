'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { exitSupportView } from '@/actions/support';
import { calloutTones } from '@/components/ui/callout';
import { DisplayDate } from '@/components/date-format-provider';
import { cn } from '@/lib/utils';

/**
 * Shown across the top of every page in a support view, so the platform admin
 * always knows whose books they are in and that they can't change them.
 */
export function SupportBanner({ companyName, endsAt }: { companyName: string; endsAt: string }) {
    const router = useRouter();
    const [pending, start] = useTransition();

    return (
        <div
            data-support-banner
            role="status"
            className={cn(
                'flex flex-wrap items-center justify-between gap-2 px-6 py-2 text-sm text-foreground',
                calloutTones.warning,
            )}
        >
            <span>
                Support view of <strong>{companyName}</strong>, read-only, ends{' '}
                <DisplayDate value={new Date(endsAt)} withTime />. Every page you open is shown in
                their audit log.
            </span>
            <button
                type="button"
                className="font-medium underline underline-offset-2 disabled:opacity-60"
                disabled={pending}
                onClick={() =>
                    start(async () => {
                        const { href } = await exitSupportView();
                        router.push(href);
                        router.refresh();
                    })
                }
            >
                {pending ? 'Leaving…' : 'Exit support view'}
            </button>
        </div>
    );
}
