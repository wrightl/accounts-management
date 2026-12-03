'use client';

import { useState, useTransition } from 'react';
import { startDemoCopy } from '@/actions/demo';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';
import { FieldError, Input, Label } from '@/components/ui/form';
import { DisplayDate } from '@/components/date-format-provider';

type Story = 'ltd' | 'sole_trader';

const STORIES: Array<{ key: Story; name: string; kind: string; points: string[] }> = [
    {
        key: 'ltd',
        name: 'Brightwater Advisory Ltd',
        kind: 'A limited company',
        points: [
            'Two directors, salaries and dividends',
            'VAT returns, corporation tax and Companies House deadlines',
            'Clients in the UK, the US and Germany',
        ],
    },
    {
        key: 'sole_trader',
        name: 'Morgan Strategy',
        kind: 'A sole trader',
        points: [
            'One consultant taking drawings',
            'VAT returns and Making Tax Digital for Income Tax',
            'Quarterly updates to send, as from April 2026',
        ],
    },
];

/** The two demo businesses, each opened (or built, the first time) with one click. */
export function DemoPicker({
    existing,
    needsName = false,
}: {
    /** The person's copies they already have, with when each goes. */
    existing: Record<Story, { expiresAt: string | null } | null>;
    /** They signed up without a name, so the picker asks for one. */
    needsName?: boolean;
}) {
    const [building, setBuilding] = useState<Story | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [name, setName] = useState('');
    const [nameError, setNameError] = useState<string | null>(null);
    const [pending, start] = useTransition();
    const missingName = needsName && !name.trim();

    return (
        <div className="mt-8 space-y-4">
            {error ? <Callout tone="danger">{error}</Callout> : null}
            {needsName ? (
                <div className="max-w-sm">
                    <Label htmlFor="demo-name" required>
                        Your name
                    </Label>
                    <Input
                        id="demo-name"
                        name="name"
                        required
                        maxLength={200}
                        value={name}
                        disabled={pending}
                        autoComplete="name"
                        aria-invalid={Boolean(nameError)}
                        aria-describedby={nameError ? 'demo-name-error' : 'demo-name-hint'}
                        onChange={(e) => {
                            setName(e.target.value);
                            setNameError(null);
                        }}
                    />
                    {nameError ? (
                        <FieldError id="demo-name-error">{nameError}</FieldError>
                    ) : (
                        <p id="demo-name-hint" className="mt-1 text-sm text-muted">
                            So the demo, and anything you do in it, shows your name.
                        </p>
                    )}
                </div>
            ) : null}
            <div className="grid gap-4 md:grid-cols-2">
                {STORIES.map((s) => {
                    const mine = existing[s.key];
                    const busy = pending && building === s.key;
                    return (
                        <Card key={s.key} className="flex flex-col">
                            <p className="text-sm text-muted">{s.kind}</p>
                            <h2 className="mt-1 font-display text-xl font-semibold">{s.name}</h2>
                            <ul className="mt-3 flex-1 list-disc space-y-1 pl-5 text-sm">
                                {s.points.map((p) => (
                                    <li key={p}>{p}</li>
                                ))}
                            </ul>
                            {mine?.expiresAt ? (
                                <p className="mt-4 text-sm text-muted">
                                    Your copy is kept until <DisplayDate value={mine.expiresAt} />.
                                </p>
                            ) : null}
                            <Button
                                type="button"
                                className="mt-4"
                                disabled={pending || missingName}
                                onClick={() => {
                                    setError(null);
                                    setNameError(null);
                                    setBuilding(s.key);
                                    start(async () => {
                                        const result = await startDemoCopy(s.key, needsName ? name.trim() : undefined);
                                        // Success redirects to the dashboard; only a refusal comes back.
                                        if (result && !result.ok) {
                                            if (result.fieldErrors?.name) setNameError(result.fieldErrors.name);
                                            else setError(result.error);
                                        }
                                    });
                                }}
                            >
                                {busy
                                    ? mine
                                        ? 'Opening…'
                                        : 'Building your demo… about a minute'
                                    : mine
                                      ? 'Open your copy'
                                      : `Explore ${s.name}`}
                            </Button>
                        </Card>
                    );
                })}
            </div>
        </div>
    );
}
