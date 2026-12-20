import { DisplayDate } from "@/components/date-format-provider";
import {
  Figure,
  ResultFigure,
  SummaryStrip,
} from "@/components/ui/list-layout";
import type { BankTransactionSummaryData } from "@/lib/bank/summary-types";

export function signedNet(pence: number, formatted: string): string {
  if (pence > 0) return `+${formatted}`;
  if (pence < 0) return `−${formatted}`;
  return formatted;
}

/**
 * Key figures above the transactions filters: the bank balance and what is
 * left to match across every imported transaction. Pass the unfiltered summary.
 */
export function TransactionsSummaryStrip({
  summary,
}: {
  summary: BankTransactionSummaryData;
}) {
  if (summary.totalCount === 0) return null;
  return (
    <SummaryStrip>
      {summary.statementBalanceFormatted ? (
        <Figure
          label="Bank balance"
          value={summary.statementBalanceFormatted}
          note={
            summary.statementBalanceDate ? (
              <>
                At <DisplayDate value={summary.statementBalanceDate} />
              </>
            ) : undefined
          }
        />
      ) : null}
      <Figure
        label="Still to match"
        value={summary.unreconciledCount}
        href={
          summary.unreconciledCount > 0
            ? "/transactions?reconciliation=unreconciled"
            : undefined
        }
        note={`${summary.reconciledPercent}% matched`}
      />
      <Figure label="Transactions imported" value={summary.totalCount} />
    </SummaryStrip>
  );
}

/** Money in, out and net for what the filters match, for the results bar. */
export function TransactionsResultsDetail({
  summary,
}: {
  summary: BankTransactionSummaryData;
}) {
  return (
    <>
      <ResultFigure
        label="In"
        value={summary.incomingFormatted}
        tone="success"
      />
      <ResultFigure label="Out" value={summary.outgoingFormatted} />
      <ResultFigure
        label="Net"
        value={signedNet(summary.netPence, summary.netFormatted)}
      />
    </>
  );
}
