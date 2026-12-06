import type { Metadata } from "next";
import { guardTenantPage, hasPermission } from "@/lib/auth";
import { AskBox } from "@/components/bookkeeper/ask-box";
import { NextStep } from "@/components/today/next-step";
import { getTodayList } from "@/lib/today/queries";
import { reportError } from "@/lib/errors/report";
import {
  CategorySuggestionList,
  FindSuggestionsButton,
  ReceiptMatchList,
} from "@/components/bookkeeper/suggestion-lists";
import { aiGatewayConfigured } from "@/lib/ai/models";
import { formatBankCategory } from "@/lib/bank/categories";
import { DAILY_QUESTION_LIMIT, questionsAskedToday } from "@/lib/bookkeeper/ask";
import { countUncategorisedOutgoing, listCategorySuggestions } from "@/lib/bookkeeper/categories";
import { listAiReceiptMatches } from "@/lib/bookkeeper/receipts";
import { getCompanySettings } from "@/lib/settings/queries";
import { Callout } from "@/components/ui/callout";
import { PageHeader } from "@/components/ui/page-header";

export const metadata: Metadata = { title: "AI bookkeeper" };

export default async function BookkeeperPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await guardTenantPage("accounts:read");
  const { companyId } = user;
  const askRaw = (await searchParams).ask;
  const initialQuestion = typeof askRaw === "string" ? askRaw.slice(0, 500) : "";
  const [canWrite, canAsk] = await Promise.all([
    hasPermission("accounts:write"),
    hasPermission("reports:read"),
  ]);
  const aiReady = aiGatewayConfigured();
  const [categories, receipts, uncategorised, asked, company, todayList] = await Promise.all([
    listCategorySuggestions(companyId),
    listAiReceiptMatches(companyId),
    countUncategorisedOutgoing(companyId),
    canAsk ? questionsAskedToday(companyId) : Promise.resolve(0),
    getCompanySettings(companyId),
    // Secondary: a failure here must not break the page, but is reported.
    getTodayList(companyId, user.localUserId ?? null, user.allows).catch((err) => {
      void reportError({
        source: "bookkeeper.next_step",
        error: err,
        companyId,
        actorUserId: user.localUserId ?? null,
      });
      return null;
    }),
  ]);

  return (
    <div>
      <PageHeader
        title="AI bookkeeper"
        description="Suggestions and answers from your own figures, which change nothing until someone accepts them."
      />
      {!aiReady ? (
        <Callout className="mt-4 max-w-2xl">
          AI isn&apos;t set up on this deployment, so questions and AI suggestions are off.
          Categories learned from your own history still work.
        </Callout>
      ) : null}

      {todayList ? (
        <div className="mt-6 max-w-3xl">
          <NextStep list={todayList} />
        </div>
      ) : null}

      {canAsk && aiReady ? (
        <section className="mt-8 max-w-3xl">
          <AskBox
            remaining={Math.max(0, DAILY_QUESTION_LIMIT - asked)}
            vatRegistered={company.vatRegistered}
            initialQuestion={initialQuestion}
            canTell={canWrite}
          />
        </section>
      ) : null}

      <section className="mt-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold">Spending categories</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted">
              {uncategorised} payment{uncategorised === 1 ? "" : "s"} out of the bank without a
              category. Suggestions follow how you&apos;ve categorised the same payee before, and
              get better each time you accept or correct one.
            </p>
          </div>
          {canWrite ? <FindSuggestionsButton /> : null}
        </div>
        <div className="mt-4">
          <CategorySuggestionList
            canWrite={canWrite}
            rows={categories.map((c) => ({
              id: c.id,
              bookedAt: c.bookedAt,
              counterparty: c.counterparty,
              amountPence: c.amountPence,
              categoryLabel: formatBankCategory(c.category),
              reason: c.reason,
              source: c.source,
            }))}
          />
        </div>
      </section>

      <section className="mt-10">
        <h2 className="font-display text-lg font-semibold">Receipts and card payments</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Matches the exact matcher couldn&apos;t make: merchant names that look different on the
          statement, or amounts changed by a tip, fee or exchange rate. Exact matches appear in{" "}
          Transactions as usual.
        </p>
        <div className="mt-4">
          <ReceiptMatchList
            canWrite={canWrite}
            rows={receipts.map((r) => ({
              matchId: r.matchId,
              expenseDescription: r.expenseDescription,
              expenseAmountPence: r.expenseAmountPence,
              spentAt: r.spentAt,
              bankAmountPence: r.bankAmountPence,
              bookedAt: r.bookedAt,
              counterparty: r.counterparty,
              explanation: (r.note ?? "").replace(/^AI:\s*/, ""),
            }))}
          />
        </div>
      </section>
    </div>
  );
}
