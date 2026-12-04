import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/ui/back-link";
import { requirePlatformAdmin } from "@/lib/platform";
import { hasDatabaseClient } from "@/db";
import {
  countCompanySupportNotes,
  getPlatformCompanyDetail,
  listCompanySupportNotes,
} from "@/lib/platform/queries";
import { ListPagination } from "@/components/ui/list-pagination";
import { listPageHref, parseListPaging, fetchPage } from "@/lib/list-paging";
import { getCompanyBillingDetail } from "@/lib/platform/billing-queries";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import {
  CompanyDeleteForm,
  CompanyDemoCopyForm,
  CompanyDemoResetForm,
  CompanyInviteAdminForm,
  CompanySupportNoteForm,
  CompanySuspendForm,
} from "@/components/platform/company-ops-forms";
import { CompanyBillingOpsForm } from "@/components/platform/company-billing-ops";
import { MemberActions } from "@/components/platform/member-actions";
import { StatusPill } from "@/components/platform/status-pill";
import { stripeDashboardUrl } from "@/lib/billing/stripe-dashboard";
import { DisplayDate } from "@/components/date-format-provider";
import { cardClasses } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { getActiveSupportGrant } from "@/lib/support/access";
import { OpenSupportViewButton } from "@/components/platform/open-support-view";

export default async function PlatformCompanyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await requirePlatformAdmin();
  const { id } = await params;
  const sp = await searchParams;

  if (!hasDatabaseClient()) {
    return (
      <div>
        <h1 className="font-display text-2xl font-semibold">Company</h1>
        <p className="mt-2 text-muted">Connect a database to inspect companies.</p>
      </div>
    );
  }

  const detail = await getPlatformCompanyDetail(id);
  if (!detail) notFound();

  const { company, demoOwner, members, recentAudit, inboundCounts, sendCounts } = detail;
  const [{ billing, entitlements }, { rows: notes, ...notesPaging }, supportGrant] = await Promise.all([
    getCompanyBillingDetail(id),
    fetchPage(
      parseListPaging(sp, "notes"),
      () => countCompanySupportNotes(id),
      (window) => listCompanySupportNotes(id, window),
    ),
    getActiveSupportGrant(id),
  ]);

  return (
    <div>
      <BackLink href="/platform/companies">Companies</BackLink>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold">{company.name}</h1>
          <p className="mt-1 text-muted">
            {company.legalName} ·{" "}
            <span className="font-mono text-xs">{company.slug}</span>
          </p>
        </div>
        {company.isDemo ? (
          <StatusPill
            status="demo"
            label={company.demoExpiresAt ? "Prospect's demo copy" : "Demo company"}
            tone="info"
            className="!text-sm normal-case"
          />
        ) : null}
        {company.suspendedAt ? (
          <StatusPill
            status="suspended"
            label={`Suspended${company.suspendedReason ? `: ${company.suspendedReason}` : ""}`}
            className="!text-sm normal-case"
          />
        ) : null}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <section className={cardClasses()}>
          <h2 className="font-display text-lg font-semibold">Support access</h2>
          {supportGrant ? (
            <div className="mt-3 space-y-3 text-sm">
              <p>
                The company&apos;s admin has let support see the books, read-only, until{" "}
                <DisplayDate value={supportGrant.expiresAt} withTime />.
                {supportGrant.reason ? <> They said: &ldquo;{supportGrant.reason}&rdquo;</> : null}
              </p>
              <p className="text-muted">
                Every page you open is written to the company&apos;s audit log, and its admins
                are told the first time you open it.
              </p>
              <OpenSupportViewButton companyId={company.id} />
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted">
              No support access. The company&apos;s admin can turn it on in Settings, Security.
            </p>
          )}
        </section>

        <section className={cardClasses()}>
          <h2 className="font-display text-lg font-semibold">Profile</h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Entity</dt>
              <dd>
                {company.entityType === "limited_company"
                  ? "Limited company"
                  : "Sole trader"}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Email</dt>
              <dd>{company.email ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Accounts email</dt>
              <dd>{company.accountsEmail ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Company number</dt>
              <dd>{company.companyNumber ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Bank</dt>
              <dd>{company.bankName ?? company.bankProvider ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Created</dt>
              <dd><DisplayDate value={company.createdAt} withTime /></dd>
            </div>
          </dl>
        </section>

        <section className={cardClasses()}>
          <h2 className="font-display text-lg font-semibold">Job counts</h2>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-muted">Inbound pending</dt>
              <dd className="text-lg font-semibold">{inboundCounts.pending}</dd>
            </div>
            <div>
              <dt className="text-muted">Inbound failed</dt>
              <dd className="text-lg font-semibold">{inboundCounts.failed}</dd>
            </div>
            <div>
              <dt className="text-muted">Send pending</dt>
              <dd className="text-lg font-semibold">{sendCounts.pending}</dd>
            </div>
            <div>
              <dt className="text-muted">Send failed</dt>
              <dd className="text-lg font-semibold">{sendCounts.failed}</dd>
            </div>
          </dl>
        </section>

        <CompanyBillingOpsForm
          companyId={company.id}
          complimentary={entitlements.complimentary}
          plan={billing.plan}
          status={billing.status}
          trialEndsAt={billing.trialEndsAt}
          currentPeriodEnd={billing.currentPeriodEnd}
          stripeCustomerId={billing.stripeCustomerId}
          stripeSubscriptionId={billing.stripeSubscriptionId}
          stripeCustomerUrl={stripeDashboardUrl("customers", billing.stripeCustomerId)}
          stripeSubscriptionUrl={stripeDashboardUrl(
            "subscriptions",
            billing.stripeSubscriptionId,
          )}
          complimentaryNote={billing.complimentaryNote}
          complimentaryExpiresAt={billing.complimentaryExpiresAt}
          readOnly={entitlements.readOnly}
        />

        <section className={cardClasses()}>
          <h2 className="font-display text-lg font-semibold">Invite admin</h2>
          <p className="mt-1 text-sm text-muted">
            Send a Clerk invite and attach the user as company admin.
          </p>
          <CompanyInviteAdminForm companyId={company.id} />
        </section>
      </div>

      <section className="mt-8">
        <h2 className="font-display text-lg font-semibold">
          Members ({members.length})
        </h2>
        <div className="mt-3">
          <Table>
            <THead>
              <TR>
                <TH>Email</TH>
                <TH>Name</TH>
                <TH>Status</TH>
                <TH className="text-right">Role &amp; actions</TH>
              </TR>
            </THead>
            <TBody>
              {members.length === 0 ? (
                <TR>
                  <TD colSpan={4} className="text-muted">
                    No members. Invite an admin above.
                  </TD>
                </TR>
              ) : (
                members.map((m) => (
                  <TR key={m.id}>
                    <TD>{m.email}</TD>
                    <TD>{m.name ?? "—"}</TD>
                    <TD>
                      {m.clerkUserId ? (
                        <StatusPill status="active" />
                      ) : (
                        <StatusPill status="pending" label="Invite pending" />
                      )}
                    </TD>
                    <TD>
                      <MemberActions
                        companyId={company.id}
                        userId={m.id}
                        email={m.email}
                        role={m.role}
                        pendingInvite={!m.clerkUserId}
                      />
                    </TD>
                  </TR>
                ))
              )}
            </TBody>
          </Table>
        </div>
      </section>

      <section className="mt-8">
        <h2 className="font-display text-lg font-semibold">Support notes</h2>
        <CompanySupportNoteForm companyId={company.id} />
        <ul className="mt-4 space-y-3">
          {notes.length === 0 ? (
            <li className="text-sm text-muted">No notes yet.</li>
          ) : (
            notes.map((n) => (
              <li
                key={n.id}
                className="rounded-xl border border-border bg-white p-4 text-sm"
              >
                <p className="whitespace-pre-wrap">{n.body}</p>
                <p className="mt-2 text-xs text-muted">
                  {n.authorName ?? n.authorEmail ?? "Unknown"} ·{" "}
                  <DisplayDate value={n.createdAt} withTime />
                </p>
              </li>
            ))
          )}
        </ul>
        <ListPagination
          {...notesPaging}
          href={(to) => listPageHref(`/platform/companies/${company.id}`, sp, to, "notes")}
        />
      </section>

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        {company.isDemo && company.demoExpiresAt ? (
          <CompanyDemoCopyForm
            companyId={company.id}
            ownerLabel={demoOwner ? (demoOwner.name ? `${demoOwner.name} (${demoOwner.email})` : demoOwner.email) : null}
            expiresAt={company.demoExpiresAt.toISOString()}
            readyAt={company.demoReadyAt ? company.demoReadyAt.toISOString() : null}
          />
        ) : null}
        {company.isDemo ? (
          <CompanyDemoResetForm companyId={company.id} companyName={company.name} />
        ) : null}
        <CompanySuspendForm
          companyId={company.id}
          suspended={Boolean(company.suspendedAt)}
        />

        <CompanyDeleteForm
          companyId={company.id}
          companyName={company.name}
        />
      </div>

      <section className="mt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="font-display text-lg font-semibold">Recent activity</h2>
          <Link
            href={`/platform/activity?companyId=${company.id}`}
            className="text-sm text-navy hover:underline"
          >
            View all →
          </Link>
        </div>
        <div className="mt-3">
          {recentAudit.length === 0 ? (
            <EmptyState description="No audit entries." />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>When</TH>
                  <TH>Actor</TH>
                  <TH>Action</TH>
                  <TH>Entity</TH>
                </TR>
              </THead>
              <TBody>
                {recentAudit.map((r) => (
                  <TR key={r.id}>
                    <TD className="whitespace-nowrap text-muted">
                      <DisplayDate value={r.createdAt} withTime />
                    </TD>
                    <TD>{r.actorName ?? r.actorEmail ?? "—"}</TD>
                    <TD className="font-mono text-xs">{r.action}</TD>
                    <TD className="text-muted">
                      {r.entityType ?? "—"}
                      {r.entityId ? ` ${r.entityId.slice(0, 8)}` : ""}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </div>
      </section>
    </div>
  );
}
