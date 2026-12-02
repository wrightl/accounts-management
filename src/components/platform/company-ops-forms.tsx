'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { FieldError, Input, Label, Textarea } from '@/components/ui/form';
import { scheduleFocusFirstFieldError } from '@/components/ui/focus-first-field-error';
import { preventResetSubmit } from '@/components/ui/prevent-reset-submit';
import { useFieldErrors } from '@/components/ui/use-field-errors';
import {
    addCompanySupportNote,
    deleteCompanyAsPlatform,
    extendDemoCopyAsPlatform,
    platformInviteCompanyAdmin,
    resetDemoCompanyAsPlatform,
    suspendCompany,
    unsuspendCompany,
} from '@/actions/platform';
import { toast } from '@/components/ui/toast';
import {
    companyInviteAdminRawFromFormData,
    parseCompanyInviteAdminInput,
    parseCompanySupportNoteInput,
    parseDeleteCompanyInput,
    parseSuspendCompanyInput,
} from '@/lib/platform/schema';
import { useAlert } from '@/components/ui/alert-dialog';
import { Card, cardClasses } from "@/components/ui/card";
import { DisplayDate } from '@/components/date-format-provider';

export function CompanySuspendForm({
    companyId,
    suspended,
}: {
    companyId: string;
    suspended: boolean;
}) {
    const router = useRouter();
    const { confirm } = useAlert();
    const [pending, start] = useTransition();
    const {
        fieldErrors,
        error,
        clearAll,
        clearField,
        applyFail,
        applyActionResult,
    } = useFieldErrors();
    const containerRef = useRef<HTMLDivElement>(null);
    const [reason, setReason] = useState('');

    return (
        <div
            ref={containerRef}
            className={cardClasses()}
        >
            <h2 className="font-display text-lg font-semibold">
                {suspended ? 'Unsuspend company' : 'Suspend company'}
            </h2>
            <p className="mt-1 text-sm text-muted">
                Suspended companies cannot write data or send outbound email via
                cron.
            </p>
            {!suspended ? (
                <div className="mt-3">
                    <Label htmlFor="suspendReason">Reason (optional)</Label>
                    <Input
                        id="suspendReason"
                        value={reason}
                        onChange={(e) => {
                            setReason(e.target.value);
                            clearField('reason');
                        }}
                        disabled={pending}
                        aria-invalid={Boolean(fieldErrors.reason)}
                        aria-describedby={
                            fieldErrors.reason
                                ? 'suspendReason-error'
                                : undefined
                        }
                    />
                    <FieldError id="suspendReason-error">
                        {fieldErrors.reason}
                    </FieldError>
                </div>
            ) : null}
            <FieldError>{error}</FieldError>
            <Button
                type="button"
                variant={suspended ? 'primary' : 'destructive'}
                className="mt-4"
                disabled={pending}
                onClick={async () => {
                    clearAll();
                    if (!suspended) {
                        const clientParsed = parseSuspendCompanyInput({
                            companyId,
                            reason,
                        });
                        if (!clientParsed.ok) {
                            applyFail(clientParsed);
                            scheduleFocusFirstFieldError(
                                containerRef.current,
                                clientParsed.fieldErrors,
                            );
                            return;
                        }
                        // Confirm outside startTransition so the dialog opens immediately.
                        const ok = await confirm({
                            title: 'Suspend this company?',
                            message:
                                'Members will be unable to change data and scheduled emails will stop until the company is unsuspended.',
                            confirmLabel: 'Suspend company',
                            variant: 'destructive',
                        });
                        if (!ok) return;
                    }
                    start(async () => {
                        const result = suspended
                            ? await unsuspendCompany(companyId)
                            : await suspendCompany(companyId, reason);
                        if (applyActionResult(result)) {
                            toast(
                                suspended
                                    ? 'Company unsuspended.'
                                    : 'Company suspended.',
                            );
                            setReason('');
                            router.refresh();
                        } else if (!result.ok) {
                            scheduleFocusFirstFieldError(
                                containerRef.current,
                                result.fieldErrors,
                            );
                        }
                    });
                }}
            >
                {suspended ? 'Unsuspend' : 'Suspend'}
            </Button>
        </div>
    );
}

export function CompanySupportNoteForm({ companyId }: { companyId: string }) {
    const router = useRouter();
    const [pending, start] = useTransition();
    const {
        fieldErrors,
        error,
        clearAll,
        clearField,
        applyFail,
        applyActionResult,
    } = useFieldErrors();
    const formRef = useRef<HTMLFormElement>(null);
    const [body, setBody] = useState('');

    return (
        <form
            ref={formRef}
            noValidate
            className="mt-3 space-y-2"
            onSubmit={preventResetSubmit(() => {
                clearAll();
                const clientParsed = parseCompanySupportNoteInput({
                    companyId,
                    body,
                });
                if (!clientParsed.ok) {
                    applyFail(clientParsed);
                    scheduleFocusFirstFieldError(
                        formRef.current,
                        clientParsed.fieldErrors,
                    );
                    return;
                }
                start(async () => {
                    const result = await addCompanySupportNote(companyId, body);
                    if (applyActionResult(result)) {
                        setBody('');
                        router.refresh();
                    } else if (!result.ok) {
                        scheduleFocusFirstFieldError(
                            formRef.current,
                            result.fieldErrors,
                        );
                    }
                });
            })}
        >
            <Label htmlFor="supportNoteBody" required>
                Support note
            </Label>
            <Textarea
                id="supportNoteBody"
                value={body}
                onChange={(e) => {
                    setBody(e.target.value);
                    clearField('body');
                }}
                rows={3}
                required
                placeholder="Add a support note…"
                disabled={pending}
                aria-invalid={Boolean(fieldErrors.body)}
                aria-describedby={
                    fieldErrors.body ? 'supportNoteBody-error' : undefined
                }
            />
            <FieldError id="supportNoteBody-error">
                {fieldErrors.body}
            </FieldError>
            <FieldError>{error}</FieldError>
            <Button type="submit" className="mt-2" disabled={pending}>
                Add note
            </Button>
        </form>
    );
}

export function CompanyInviteAdminForm({ companyId }: { companyId: string }) {
    const router = useRouter();
    const [pending, start] = useTransition();
    const {
        fieldErrors,
        error,
        clearAll,
        clearField,
        applyFail,
        applyActionResult,
    } = useFieldErrors();
    const formRef = useRef<HTMLFormElement>(null);

    return (
        <form
            ref={formRef}
            noValidate
            className="mt-3 space-y-3"
            onSubmit={preventResetSubmit((formData, form) => {
                clearAll();
                formData.set('companyId', companyId);
                const clientParsed = parseCompanyInviteAdminInput(
                    companyInviteAdminRawFromFormData(formData),
                );
                if (!clientParsed.ok) {
                    applyFail(clientParsed);
                    scheduleFocusFirstFieldError(
                        formRef.current,
                        clientParsed.fieldErrors,
                    );
                    return;
                }
                start(async () => {
                    const result = await platformInviteCompanyAdmin(formData);
                    if (applyActionResult(result)) {
                        toast('Invitation sent.');
                        form.reset();
                        router.refresh();
                    } else if (!result.ok) {
                        scheduleFocusFirstFieldError(
                            formRef.current,
                            result.fieldErrors,
                        );
                    }
                });
            })}
        >
            <input type="hidden" name="companyId" value={companyId} />
            <div>
                <Label htmlFor="companyInviteEmail" required>
                    Email
                </Label>
                <Input
                    id="companyInviteEmail"
                    name="email"
                    type="email"
                    required
                    disabled={pending}
                    aria-invalid={Boolean(fieldErrors.email)}
                    aria-describedby={
                        fieldErrors.email
                            ? 'companyInviteEmail-error'
                            : undefined
                    }
                    onChange={() => clearField('email')}
                />
                <FieldError id="companyInviteEmail-error">
                    {fieldErrors.email}
                </FieldError>
            </div>
            <div>
                <Label htmlFor="companyInviteName">Name (optional)</Label>
                <Input
                    id="companyInviteName"
                    name="name"
                    type="text"
                    disabled={pending}
                    aria-invalid={Boolean(fieldErrors.name)}
                    aria-describedby={
                        fieldErrors.name ? 'companyInviteName-error' : undefined
                    }
                    onChange={() => clearField('name')}
                />
                <FieldError id="companyInviteName-error">
                    {fieldErrors.name}
                </FieldError>
            </div>
            <FieldError>{error}</FieldError>
            <Button type="submit" disabled={pending}>
                Invite admin
            </Button>
        </form>
    );
}

export function CompanyDeleteForm({
    companyId,
    companyName,
}: {
    companyId: string;
    companyName: string;
}) {
    const router = useRouter();
    const { confirm, alert } = useAlert();
    const [pending, start] = useTransition();
    const {
        fieldErrors,
        error,
        clearAll,
        clearField,
        applyFail,
        applyActionResult,
    } = useFieldErrors();
    const containerRef = useRef<HTMLDivElement>(null);
    const [confirmationName, setConfirmationName] = useState('');

    return (
        <div
            ref={containerRef}
            className="rounded-2xl border border-destructive/25 bg-destructive/5 p-5"
        >
            <h2 className="font-display text-lg font-semibold text-destructive">
                Delete company
            </h2>
            <p className="mt-1 text-sm text-muted">
                Permanently delete this company, all tenant data, and member
                accounts (Clerk + database). Type{' '}
                <span className="font-semibold">{companyName}</span> to confirm.
            </p>
            <div className="mt-3">
                <Label htmlFor="platformDeleteConfirmation" required>
                    Company name
                </Label>
                <Input
                    id="platformDeleteConfirmation"
                    value={confirmationName}
                    onChange={(e) => {
                        setConfirmationName(e.target.value);
                        clearField('confirmationName');
                    }}
                    disabled={pending}
                    autoComplete="off"
                    aria-invalid={Boolean(fieldErrors.confirmationName)}
                    aria-describedby={
                        fieldErrors.confirmationName
                            ? 'platformDeleteConfirmation-error'
                            : undefined
                    }
                />
                <FieldError id="platformDeleteConfirmation-error">
                    {fieldErrors.confirmationName}
                </FieldError>
            </div>
            <FieldError>{error}</FieldError>
            <Button
                type="button"
                variant="destructive"
                className="mt-4"
                disabled={pending}
                onClick={async () => {
                    clearAll();
                    const clientParsed = parseDeleteCompanyInput({
                        companyId,
                        confirmationName,
                    });
                    if (!clientParsed.ok) {
                        applyFail(clientParsed);
                        scheduleFocusFirstFieldError(
                            containerRef.current,
                            clientParsed.fieldErrors,
                        );
                        return;
                    }
                    // Confirm must run outside startTransition — otherwise the
                    // dialog open update is deferred while pending waits on it.
                        const ok = await confirm({
                            title: 'Delete company permanently?',
                            message: `This permanently deletes ${companyName}, all of its data, and member accounts. This cannot be undone.`,
                            confirmLabel: 'Delete company',
                            variant: 'destructive',
                        });
                    if (!ok) return;

                    start(async () => {
                        const result = await deleteCompanyAsPlatform(
                            companyId,
                            confirmationName,
                        );
                        if (result.ok) {
                            toast('Company deleted.');
                            router.push('/platform/companies');
                            router.refresh();
                            return;
                        }
                        applyActionResult(result);
                        if (!result.ok) {
                            scheduleFocusFirstFieldError(
                                containerRef.current,
                                result.fieldErrors,
                            );
                            // Don't await — awaiting alert inside a transition
                            // defers the dialog the same way confirm did.
                            void alert({
                                title: "Couldn't delete company",
                                message: result.error,
                            });
                        }
                    });
                }}
            >
                {pending ? 'Deleting…' : 'Delete company'}
            </Button>
        </div>
    );
}

/** Rebuild a demo company's records up to today. Shown only for demo companies. */
export function CompanyDemoResetForm({
    companyId,
    companyName,
}: {
    companyId: string;
    companyName: string;
}) {
    const router = useRouter();
    const { confirm, alert } = useAlert();
    const [pending, start] = useTransition();

    return (
        <Card>
            <h2 className="font-display text-lg font-semibold">
                Reset demo data
            </h2>
            <p className="mt-1 text-sm text-muted">
                Delete everything recorded in {companyName} and rebuild three
                years of sample books ending today. Members, logins and billing
                stay as they are. Takes up to a minute.
            </p>
            <Button
                type="button"
                variant="secondary"
                className="mt-4"
                disabled={pending}
                onClick={async () => {
                    // Confirm must run outside startTransition, or the dialog waits on it.
                    const ok = await confirm({
                        title: 'Reset demo data?',
                        message: `Everything in ${companyName}, including anything added during a demo, is replaced with fresh sample data dated up to today.`,
                        confirmLabel: 'Reset demo data',
                    });
                    if (!ok) return;
                    start(async () => {
                        const result = await resetDemoCompanyAsPlatform(companyId);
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
            </Button>
        </Card>
    );
}

/** A prospect's demo copy: who it's for, when it goes, and keeping it for longer. */
export function CompanyDemoCopyForm({
    companyId,
    ownerLabel,
    expiresAt,
    readyAt,
}: {
    companyId: string;
    /** The owner's name and email, or null once their account is gone. */
    ownerLabel: string | null;
    expiresAt: string;
    readyAt: string | null;
}) {
    const router = useRouter();
    const { alert } = useAlert();
    const [pending, start] = useTransition();

    return (
        <Card>
            <h2 className="font-display text-lg font-semibold">
                Prospect’s demo copy
            </h2>
            <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                    <dt className="text-muted">Built for</dt>
                    <dd>{ownerLabel ?? 'Account since deleted'}</dd>
                </div>
                <div className="flex justify-between gap-4">
                    <dt className="text-muted">Finished building</dt>
                    <dd>
                        {readyAt ? (
                            <DisplayDate value={readyAt} withTime />
                        ) : (
                            'Not finished'
                        )}
                    </dd>
                </div>
                <div className="flex justify-between gap-4">
                    <dt className="text-muted">Deleted on</dt>
                    <dd>
                        <DisplayDate value={expiresAt} />
                    </dd>
                </div>
            </dl>
            <p className="mt-3 text-sm text-muted">
                Keep it for longer, for example while a prospect is still
                deciding. Deleting it below keeps the prospect’s own account.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
                {[7, 14, 30].map((days) => (
                    <Button
                        key={days}
                        type="button"
                        variant="secondary"
                        disabled={pending}
                        onClick={() =>
                            start(async () => {
                                const result = await extendDemoCopyAsPlatform(
                                    companyId,
                                    days,
                                );
                                if (result.ok) {
                                    toast(`Kept for ${days} more days.`);
                                    router.refresh();
                                    return;
                                }
                                void alert({
                                    title: "Couldn't extend the demo copy",
                                    message: result.error,
                                });
                            })
                        }
                    >
                        +{days} days
                    </Button>
                ))}
            </div>
        </Card>
    );
}
